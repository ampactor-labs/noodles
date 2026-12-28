// localStorage that can't take the app down with it. A browser told to block
// site data throws on the first touch of `localStorage`, even inside a typeof,
// and one bare read at startup used to leave a blank page. Reads come back
// null and writes come back false instead; the caller decides if that matters.
export const store = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false; // blocked, or full
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* blocked: nothing was there to remove */
    }
  },
};
