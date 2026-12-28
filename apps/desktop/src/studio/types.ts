// Shared callbacks passed from the Studio main module to each section.

import type { LicenceInfo, StudioOverview } from "./api";

export interface StudioActions {
  refresh(): Promise<void>;
  go(tab: string, bookId?: string): Promise<void>;
  acceptLicence(): Promise<void>;
  setStatus(text: string, isError?: boolean): void;
}

export interface SectionContext {
  overview: StudioOverview;
  licence: LicenceInfo;
  actions: StudioActions;
}
