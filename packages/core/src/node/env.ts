/** The setting `FERMATE_<name>`, or the one from when Fermate was called Gyrus. */
export const setting = (name: string): string | undefined => process.env[`FERMATE_${name}`] || process.env[`GYRUS_${name}`] || undefined
