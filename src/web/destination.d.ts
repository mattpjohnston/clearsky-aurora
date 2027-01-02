export function inForecastGrid(lat: number, lon: number): boolean;
export function parseGridPin(input: unknown): { lat: number; lon: number; key: string } | null;
export function isAllowedPushEndpoint(endpoint: unknown, allowedOrigins?: readonly string[]): URL | null;
export function maskPushEndpoint(endpoint: string): string;
