export type Place = { name: string; lat: number; lon: number };
export type Location = Place & { slug: string; region: string };
export const locations: Location[];
