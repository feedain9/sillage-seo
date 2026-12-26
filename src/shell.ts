/** Texte prêt à coller dans un terminal. Rien n’y est interprété par le shell. */
export const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
export const shell = (value: string) => (/^[\w@%+=:,./-]+$/.test(value) ? value : quote(value))
