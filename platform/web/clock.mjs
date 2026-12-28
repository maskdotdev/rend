// The server's time on this device. An answer that says when it was written was written between the question and its arrival,
// so each one says how early and how late the server's clock can be. What all of the last minute agree on is a narrow piece,
// and one slow answer never makes it wider.
const KEEP = 60_000;

export function createClock(now) {
  let seen = [], low, high, trip = Infinity;

  return {
    /** The server's clock showed `server` some time after `asked` and before now. Without `asked` it only cannot be earlier, and
     *  without `server` the answer only says how long the way is. */
    note(server, asked = -Infinity) {
      const at = now(), known = Number.isFinite(server), last = seen.at(-1);
      const next = { at, low: known ? server - at : -Infinity, high: known ? server - asked : Infinity, trip: at - asked };
      // Of those without a question the best of each second is enough, however often the server tells.
      if (next.trip === Infinity && last?.trip === Infinity && at - last.at < 1000) {
        if (next.low <= last.low) return;
        seen.pop();
      }
      // An older one that says no more than this one is of no use, so the list stays short however often the server tells.
      seen = seen.filter(one => at - one.at < KEEP && (one.low > next.low || one.high < next.high || one.trip < next.trip));
      seen.push(next);
      const agree = () => {
        low = -Infinity;
        high = trip = Infinity;
        for (const one of seen) {
          low = Math.max(low, one.low);
          high = Math.min(high, one.high);
          trip = Math.min(trip, one.trip);
        }
      };
      agree();
      // Nothing fits all of them, so somebody set a clock or this is another server. The newest is right.
      if (low > high) {
        seen = seen.slice(-1);
        agree();
      }
    },
    /** This device's clock stood still, so what it knows is no use. The old time goes on until the next answer. */
    forget() { seen = []; },
    /** In the server's milliseconds, or undefined as long as it never told. */
    time() {
      if (!(low > -Infinity)) return undefined;
      const wide = Math.min(high - low, trip); // without a question nobody knows how wide it is
      return now() + low + (wide < Infinity ? wide / 2 : 0);
    },
    /** The shortest way there and back of the last minute. */
    get trip() { return trip; },
  };
}
