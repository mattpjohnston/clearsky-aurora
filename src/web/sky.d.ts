import type { Snapshot } from "../sky";
import type { Location, Place } from "./locations.js";
export const H: number;
type Reading = {
  time: number;
  aurora: number;
  dark: number;
  cloud: number;
  moon: number;
  visible: number;
};
export function read(data: Snapshot, lat: number, lon: number, h: number, replay: boolean): Reading;
export function outlook(
  data: Snapshot,
  places: Location[],
  hours: number,
  from: number,
): { label: string; clear?: Reading; pin?: Location; clearestPin?: Location; clearest?: Reading };
export function darkWindow(pin: Place, start: number): [number, number] | null;
export const ukPlaces: Location[];
export function ukOutlook(
  data: Snapshot,
): ReturnType<typeof outlook> & { peak: number; summary: string; location: Location };
export function nightPeriod(start: number): { hours: number; noon: number };
export function clearHour(row: Reading): boolean;
export function activity(kp: number): string;
export function freshness(data: Snapshot, now: number, windTime?: number): { stale: boolean; label: string };
