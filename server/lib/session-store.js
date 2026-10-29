// @ts-check
/**
 * The login-session store, with a short memory in front of Postgres.
 *
 * The database is ~70 ms away from the server, and every request used to read the session (1 round trip)
 * and write its new expiry back before answering (another). Here a session read in the last 30 seconds comes
 * from memory, and the expiry is written at most every 5 minutes (it lasts hours, so nothing runs out early).
 * Changed sessions are still written straight away. One server instance, so the memory is the only copy.
 */

const READ_TTL = 30_000;
const TOUCH_EVERY = 5 * 60_000;

/** @type {Map<string, { sess: any, until: number }>} */
const memory = new Map();
/** @type {Map<string, number>} */
const touched = new Map();

/** Sessions removed straight from the database (signing other devices out): drop what memory holds. */
export function forgetSessions(/** @type {string} */ sid = '') {
  if (sid) { memory.delete(sid); touched.delete(sid); } else { memory.clear(); touched.clear(); }
}

/** @param {any} Base the connect-pg-simple store class */
export function cachedStore(Base) {
  return class CachedStore extends Base {
    /** @param {string} sid @param {(err: any, sess?: any) => void} cb */
    get(sid, cb) {
      const hit = memory.get(sid);
      if (hit && hit.until > Date.now()) return cb(null, structuredClone(hit.sess));
      super.get(sid, (/** @type {any} */ err, /** @type {any} */ sess) => {
        if (!err && sess) memory.set(sid, { sess: structuredClone(sess), until: Date.now() + READ_TTL });
        else memory.delete(sid);
        cb(err, sess);
      });
    }
    /** @param {string} sid @param {any} sess @param {(err?: any) => void} cb */
    set(sid, sess, cb) {
      memory.set(sid, { sess: JSON.parse(JSON.stringify(sess)), until: Date.now() + READ_TTL });
      touched.set(sid, Date.now());
      super.set(sid, sess, cb);
    }
    /** @param {string} sid @param {any} sess @param {(err?: any) => void} cb */
    touch(sid, sess, cb) {
      const hit = memory.get(sid);
      if (hit) hit.sess.cookie = JSON.parse(JSON.stringify(sess.cookie));
      if (Date.now() - (touched.get(sid) || 0) < TOUCH_EVERY) return cb?.();
      touched.set(sid, Date.now());
      super.touch(sid, sess, cb);
    }
    /** @param {string} sid @param {(err?: any) => void} cb */
    destroy(sid, cb) {
      forgetSessions(sid);
      super.destroy(sid, cb);
    }
  };
}
