import type { AutomaApi } from '../shared/api';

declare global {
  interface Window {
    automaApi: AutomaApi;
  }
}

export {};

