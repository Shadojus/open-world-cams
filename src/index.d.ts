export type Category = 'TRAFFIC' | 'MOUNTAIN' | 'VOLCANO' | 'COAST' | 'OBSERVATORY' | 'PARK' | 'WATERWAY' | 'OTHER';
export type MediaType = 'snapshot-jpg' | 'hls-m3u8' | 'official-page';

export interface Cam {
  id: string;
  sourceId: string;
  name: string;
  category: Category;
  /** ISO 3166-1 alpha-2 (AQ for Antarctica) */
  country: string;
  lat: number;
  lon: number;
  /** View bearing, degrees clockwise from north; null = unknown */
  azimuthDeg: number | null;
  fovDeg: number;
  mediaType: MediaType;
  /** Operator-hosted image URL (hotlink only, never re-hosted) */
  imageUrl: string | null;
  pageUrl: string;
  operator: string;
  license: string;
  attribution: string;
  refreshSeconds: number | null;
  verifiedAt?: string;
  notes?: string;
}

export interface CamWithDistance extends Cam { distanceKm: number }

export interface Source {
  id: string; name: string; operator: string; country: string; categories: string[];
  endpointUrl: string; docsUrl: string; allowedHosts: string[];
  license: string; licenseUrl: string; attribution: string; liveAdapter: boolean;
}

export interface GeoJsonPolygonFeature {
  type: 'Feature';
  properties: { id: string; azimuthDeg: number | null; fovDeg: number; rangeKm: number };
  geometry: { type: 'Polygon'; coordinates: number[][][] };
}

export interface CamHealth {
  id: string; ok: boolean; status: number | null; contentType?: string | null;
  ageSeconds?: number | null; error?: string; checkedAt: string;
}

export const CATEGORIES: readonly Category[];
export const MEDIA_TYPES: readonly MediaType[];
export const ALLOWED_CAM_HOSTS: ReadonlySet<string>;

export function isApprovedMediaUrl(url: unknown): boolean;
export function validateCam(cam: unknown): string[];
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number;
export function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number;
export function destinationPoint(lat: number, lon: number, bearing: number, distanceKm: number): [number, number];
export function coneGeometry(cam: Pick<Cam, 'id' | 'lat' | 'lon'> & Partial<Pick<Cam, 'azimuthDeg' | 'fovDeg'>>, rangeKm?: number, steps?: number): GeoJsonPolygonFeature;

export function loadCams(): Cam[];
export function loadWorldCams(): Cam[];
export function loadSources(): { schemaVersion: string; policy: Record<string, unknown>; sources: Source[] };

export class CamIndex {
  constructor(cams?: Cam[]);
  cams: Cam[];
  get(id: string): Cam | null;
  near(lat: number, lon: number, opts?: { radiusKm?: number; category?: string; limit?: number }): CamWithDistance[];
  search(q?: string, opts?: { category?: string; country?: string; sourceId?: string; limit?: number }): Cam[];
  categories(): Record<Category, number>;
  geojson(cams?: Cam[]): { type: 'FeatureCollection'; features: unknown[] };
  cones(cams?: Cam[], rangeKm?: number): { type: 'FeatureCollection'; features: GeoJsonPolygonFeature[] };
}

export function getLiveIndex(opts?: { baseIndex?: CamIndex; ttlMs?: number; fetchImpl?: typeof fetch; timeoutMs?: number; now?: () => number }): Promise<CamIndex>;
export function clearLiveCache(): void;
export function checkCamHealth(cam: Cam, opts?: { fetchImpl?: typeof fetch; timeoutMs?: number; now?: () => number }): Promise<CamHealth>;

export const digitraffic: {
  SOURCE_ID: string; BASE: string;
  fetchStations(opts?: object): Promise<unknown>;
  fetchStation(id: string, opts?: object): Promise<unknown>;
  fetchLiveCams(opts?: object): Promise<Cam[]>;
  toCams(detail: unknown, opts?: object): Cam[];
};
export const caltrans: {
  SOURCE_ID: string; DISTRICTS: readonly number[];
  districtUrl(n: number): string;
  fetchDistrict(n: number, opts?: object): Promise<unknown>;
  extractViewingAzimuth(text: unknown): number | null;
  toCams(doc: unknown): Cam[];
};

export default CamIndex;
