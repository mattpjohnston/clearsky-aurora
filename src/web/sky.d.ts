import type { Snapshot } from "../sky";
import type { Place } from "./locations.js";
export const H: number;
type Reading = {
  time: number;
  aurora: number;
  dark: number;
  cloud: number;
  totalCloud: number;
  moon: number;
  visible: number;
};
export function read(data: Snapshot, lat: number, lon: number, h: number, replay: boolean): Reading;
export function outlook(
  data: Snapshot,
  places: Place[],
  hours: number,
  from: number,
): { label: string; clear?: Reading; pin?: Place; clearestPin?: Place; clearest?: Reading };
export function darkWindow(pin: Place, start: number): [number, number] | null;
export const ukPlaces: Place[];
export function ukOutlook(data: Snapshot, hours: number, from: number): ReturnType<typeof outlook> & { peak: number };
