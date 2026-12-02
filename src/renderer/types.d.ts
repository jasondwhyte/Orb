import type { OrbApi } from '../main/preload';

declare global {
  interface Window {
    orb: OrbApi;
  }
}

export {};
