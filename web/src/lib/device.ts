/** Touch-first device (iPad, phone): text fields are not focused on their own there, so no keyboard pops up uninvited. */
export const isTouch = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
