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
        ("jobs", Word, [c.c_void_p]),
        ("launch", c.c_int, [c.c_void_p, Word, Word, c.c_void_p]),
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


class Worlds:
    """One owner. Each row is an independent world. Use as a context manager.

    Actions and observations are persistent ctypes arrays and support the buffer
    protocol. Fill actions before each step. Read or copy results before the
    next step. Never use a borrowed view while its batch is running.
    """

    def __init__(self, library, worlds, *, jobs, action_words, state_words, observation_words):
        self.count = _positive("worlds", worlds)
        _positive("jobs", jobs)
        self._lib = _library(library)

        def matrix(width):
            row = Word * _positive("row width", width)
            return (row * worlds)()

        self._inputs = matrix(action_words)
        self._states = matrix(state_words)
        self._outputs = matrix(observation_words)
        buffers = (self._inputs, self._states, self._outputs)
        self.storage_bytes = sum(map(c.sizeof, buffers))
        spans = [_Rows(c.cast(c.addressof(buf), c.POINTER(Word)), len(buf[0])) for buf in buffers]
        self._pool = self._lib.rend_open(worlds, jobs, *spans)
        if not self._pool:
            code = c.get_errno()
            raise OSError(code, os.strerror(code))
        # A pending fork also borrows the mark. The finalizer outlives the
        # Python owner, even if a caller abandons a launch without waiting.
        self._mark = []
        self._release = weakref.finalize(self, _release, self._lib.rend_close, self._pool, (*buffers, self._mark))
        self.jobs = self._lib.rend_jobs(self._pool)
        self._owner = current_thread()
        self._pending = 0

    def _check_owner(self):
        if current_thread() is not self._owner:
            raise RuntimeError("Use a batch from its creating thread")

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

    def launch(self, ticks, *, count=None, from_mark=False):
        """Start up to count rows. Run another pool or policy before wait()."""
        self._idle()
        n = self.count if count is None else _positive("count", count)
        if n > self.count or type(ticks) is not int or not 0 <= ticks <= 0xffffffff:
            raise ValueError("Invalid batch count or tick budget")
        if from_mark and not self._mark:
            raise ValueError("Call mark() before a fork")
        start = self._mark[0] if from_mark else None
        if not self._lib.rend_launch(self._pool, n, ticks, start):
            raise RuntimeError("Could not launch the batch")
        self._pending = n

    def wait(self):
        """Join the batch. Consume exactly the submitted actions, once."""
        self._check_owner()
        if not self._pending:
            raise RuntimeError("No batch in flight")
        self._lib.rend_wait(self._pool)
        c.memset(self._inputs, 0, self._pending * c.sizeof(self._inputs[0]))
        self._pending = 0
        return self._outputs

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
        self._check_owner()
        if self._release.alive:
            if self._pending:
                self.wait()
            self._release()
            self._mark.clear()
            del self._states, self._inputs, self._outputs

    def __enter__(self):
        self._idle()
        return self

    def __exit__(self, *exc):
        self.close()
