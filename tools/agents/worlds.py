"""Dense native batches for a Blood game exporting rend_world. Python 3, no extra packages."""
import ctypes as c
import os
from threading import current_thread
import weakref

Word = c.c_uint32


class _Rows(c.Structure):
    _fields_ = [("words", c.POINTER(Word)), ("columns", Word)]


def _library(path):
    lib = c.CDLL(str(path), use_errno=True)
    for name, result, args in [
        ("open", c.c_void_p, [Word, Word, _Rows, _Rows, _Rows]),
        ("forks", c.c_void_p, [Word, Word, _Rows, Word, _Rows]),
        ("jobs", Word, [c.c_void_p]),
        ("launch", c.c_int, [c.c_void_p, Word, Word, c.c_void_p]),
        ("pending", Word, [c.c_void_p]),
        ("poll", c.c_int, [c.c_void_p, Word]),
        ("wait", None, [c.c_void_p]),
        ("close", None, [c.c_void_p]),
    ]:
        fn = getattr(lib, "rend_" + name)
        fn.restype, fn.argtypes = result, args
    return lib


def _release(close, pool, buffers):
    # Keep every borrowed buffer alive until the last worker is joined.
    close(pool)


def _positive(name, n):
    if type(n) is not int or not 0 < n <= 0xffffffff:
        raise ValueError(f"{name} must be a positive 32-bit integer")
    return n


def _matrix(rows, width):
    return (Word * _positive("row width", width) * rows)()


def _span(matrix):
    return _Rows(c.cast(c.addressof(matrix), c.POINTER(Word)), len(matrix[0]))


class _Batch:
    """The ownership rules shared by Worlds and Forks: one owner, one batch in flight."""

    tick_limit = 0xffffffff

    def __init__(self, lib, jobs, inputs, states, outputs, view, held):
        _positive("jobs", jobs)
        if hasattr(os, "sched_getaffinity"):
            try:
                jobs = min(jobs, len(os.sched_getaffinity(0)))
            except OSError:
                pass  # The native pool also limits jobs to online cores.
        self.count = len(inputs)
        self._lib, self._inputs, self._outputs = lib, inputs, outputs
        if view and c.sizeof(view) != c.sizeof(outputs[0]):
            raise ValueError("Result type must cover exactly one row")
        self._results = (view * self.count).from_buffer(outputs) if view else outputs
        create = lib.rend_open if isinstance(states, _Rows) else lib.rend_forks
        self._pool = create(self.count, jobs, _span(inputs), states, _span(outputs))
        if not self._pool:
            code = c.get_errno()
            raise OSError(code, os.strerror(code))
        # The finalizer outlives the Python owner, even if a caller abandons a
        # launch without waiting. It must also hold any checkpoint in use.
        self._release = weakref.finalize(self, _release, lib.rend_close, self._pool, (inputs, outputs, held))
        self.jobs = lib.rend_jobs(self._pool)
        self.storage_bytes = c.sizeof(inputs) + c.sizeof(outputs)
        self._owner = current_thread()
        self._pending = 0

    def _check_owner(self):
        if current_thread() is not self._owner:
            raise RuntimeError("Use a batch from its creating thread")

    @property
    def pending(self):
        """Number of rows awaiting wait(), including after an interruption."""
        self._check_owner()
        return self._pending if self._release.alive else 0

    def _idle(self):
        self._check_owner()
        if not self._release.alive:
            raise RuntimeError("The batch is closed")
        if self._pending:
            raise RuntimeError("Call wait() before accessing this batch")

    @property
    def actions(self):
        self._idle()
        return self._inputs

    @property
    def observations(self):
        self._idle()
        return self._outputs

    @property
    def scores(self):
        """Typed live rows, overwritten by the next step."""
        self._idle()
        return self._results

    def _launch(self, ticks, count, start):
        n = self.count if count is None else _positive("count", count)
        if n > self.count or type(ticks) is not int or not 0 <= ticks <= self.tick_limit:
            raise ValueError("Invalid batch count or tick budget")
        try:
            if not self._lib.rend_launch(self._pool, n, ticks, start):
                raise RuntimeError("Could not launch the batch")
            self._pending = n
        except BaseException:
            # A signal may arrive on either side of the native call. Only
            # the pool knows whether it took ownership of these actions.
            self._pending = self._lib.rend_pending(self._pool)
            raise

    def _join(self):
        self._lib.rend_wait(self._pool)

    def wait(self):
        """Join the batch. Consume exactly the submitted actions, once."""
        self._check_owner()
        if not self._pending or not self._release.alive:
            raise RuntimeError("No batch in flight")
        # Keep the count until actions are cleared. A second wait after
        # an interrupted join finishes bookkeeping without repeating a step.
        self._join()
        c.memset(self._inputs, 0, self._pending * c.sizeof(self._inputs[0]))
        self._pending = 0
        return self._results

    def close(self):
        self._check_owner()
        self._release()
        self._inputs = self._outputs = self._results = None

    def __enter__(self):
        self._idle()
        return self

    def __exit__(self, *exc):
        self.close()


class Worlds(_Batch):
    """One owner. Each row is an independent world. Use as a context manager.

    Actions and observations are persistent ctypes arrays and support the buffer
    protocol. Fill actions before each step. Read or copy results before the
    next step. Never use a borrowed view while its batch is running.
    An optional view gives the ctypes type of each row returned by step().
    """

    def __init__(self, library, worlds, *, jobs, action_words, state_words, observation_words, view=None):
        _positive("worlds", worlds)
        _positive("jobs", jobs)
        self._states = _matrix(worlds, state_words)
        self._mark = []
        super().__init__(_library(library), jobs, _matrix(worlds, action_words), _span(self._states),
                         _matrix(worlds, observation_words), view, (self._states, self._mark))
        self.storage_bytes += c.sizeof(self._states)

    def launch(self, ticks, *, count=None, from_mark=False):
        """Start up to count rows. Run another pool or policy before wait()."""
        self._idle()
        if from_mark and not self._mark:
            raise ValueError("Call mark() before a fork")
        self._launch(ticks, count, self._mark[0] if from_mark else None)

    def step(self, ticks, *, count=None, from_mark=False):
        """Advance a prefix. With from_mark=True, fork before applying each action."""
        self.launch(ticks, count=count, from_mark=from_mark)
        return self.wait()

    def mark(self, index=0):
        """Keep one private checkpoint, replaced only by the next mark."""
        self._idle()
        if type(index) is not int or not 0 <= index < self.count or self._outputs[index][0] != 1:
            raise ValueError("Mark a world after a successful step")
        self._mark[:] = bytes(self._states[index]), bytes(self._outputs[index])

    def forks(self, options, *, jobs=None, view=None):
        """Try many actions from the current mark, keeping results but no worlds."""
        self._idle()
        if not self._mark:
            raise ValueError("Call mark() before forks()")
        return Forks(self, _positive("options", options), 8 if jobs is None else jobs,
                     view or self._results._type_)

    def restore(self, index=None):
        """Restore the state and its last result, without stepping any world."""
        self._idle()
        if not self._mark:
            raise ValueError("Call mark() before restore()")
        if index is not None and (type(index) is not int or not 0 <= index < self.count):
            raise IndexError(index)
        state, result = self._mark
        if index is None:
            c.memset(self._inputs, 0, c.sizeof(self._inputs))
        else:
            c.memset(self._inputs[index], 0, c.sizeof(self._inputs[index]))
        for i in range(self.count) if index is None else (index,):
            c.memmove(self._states[i], state, len(state))
            c.memmove(self._outputs[i], result, len(result))

    def close(self):
        if self._release.alive and self._pending:
            self.wait()
        super().close()
        self._states = None
        self._mark.clear()


class Forks(_Batch):
    """Alternatives to one checkpoint. Open with Worlds.forks().

    Every step starts from the same mark until rebind(), even if the source has
    since moved on or closed. Each thread reuses one state.
    An interrupt does not pause worker threads. If pending is nonzero, wait()
    finishes the batch and close() drops the rows that have not started.
    """

    def __init__(self, parent, options, jobs, view):
        self._start = [parent._mark[0]]  # immutable bytes, shared without a copy
        self.tick_limit = parent.tick_limit
        super().__init__(parent._lib, jobs, (parent._inputs._type_ * options)(),
                         len(self._start[0]) // c.sizeof(Word),
                         _matrix(options, c.sizeof(view) // c.sizeof(Word)), view, self._start)
        self.storage_bytes += self.jobs * len(self._start[0])

    def rebind(self, worlds):
        """Switch to the current mark of worlds, reusing this pool's threads and memory.

        Actions and scores are kept. The source may then advance, mark or close.
        """
        self._idle()
        if not isinstance(worlds, Worlds):
            raise ValueError("Use a pool with a saved mark")
        worlds._idle()
        if not worlds._mark:
            raise ValueError("Call mark() before rebind()")
        start = worlds._mark[0]
        if worlds._lib._handle != self._lib._handle or len(start) != len(self._start[0]):
            raise ValueError("Use a mark from the same game and size")
        self._start[0] = start

    def launch(self, ticks, *, count=None):
        """Start every option, or a prefix, in one dispatch."""
        self._idle()
        self._launch(ticks, count, self._start[0])

    def step(self, ticks, *, count=None):
        """Apply each action to its own copy of the mark, then advance it."""
        self.launch(ticks, count=count)
        return self.wait()

    def _join(self):
        # Yield for Python signals after 12 ms or one longer simulation.
        while self._lib.rend_poll(self._pool, 12):
            pass
        super()._join()

    def close(self):
        super().close()
        self._start = None
