// Original PDF pages, drawn page by page with PDF.js (Apache-2.0).
//
// This module is loaded only when the reader switches a PDF to its original
// view, so PDF.js is not part of the first web load. Every control here is a
// Lumcroft control from the control kit, not a native browser control.

import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

import { api } from "./api";
import { button, slider, type SliderControl } from "./controls";
import { PDF_BROKEN_MESSAGE, PDF_LOCKED_MESSAGE } from "./pdf-text";

const MIN_ZOOM = 50;
const MAX_ZOOM = 250;
const ZOOM_STEP = 10;

function asBytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    const view = value as Uint8Array;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  throw new Error("The PDF file could not be read.");
}

function plainReason(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  const text = error instanceof Error ? error.message : String(error);
  if (name === "PasswordException" || /password|encrypt/i.test(`${name} ${text}`)) {
    return PDF_LOCKED_MESSAGE;
  }
  if (/larger than 64 MB/i.test(text)) return text;
  if (/Open the PDF file again|PDF file could not be read/i.test(text)) return text;
  return PDF_BROKEN_MESSAGE;
}

export class PdfPages {
  readonly element: HTMLElement;

  private readonly canvasWrap: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly status: HTMLElement;
  private readonly pageLabel: HTMLElement;
  private readonly zoomLabel: HTMLElement;
  private readonly prevButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly zoomOut: HTMLButtonElement;
  private readonly zoomIn: HTMLButtonElement;
  private readonly zoomSlider: SliderControl;

  private doc: PDFDocumentProxy | null = null;
  private viewPath: string | null = null;
  private page = 1;
  private zoom = 100;
  private renderTask: RenderTask | null = null;
  private renderRun = 0;
  private destroyed = false;
  private loading = false;

  constructor(element: HTMLElement) {
    this.element = element;
    this.element.classList.add("pdf-stage");
    this.element.innerHTML = "";

    const toolbar = document.createElement("div");
    toolbar.className = "pdf-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Original PDF pages");

    this.prevButton = button("Previous", {
      onClick: () => void this.step(-1),
    });
    this.prevButton.classList.add("pdf-prev");
    this.nextButton = button("Next", {
      onClick: () => void this.step(1),
    });
    this.nextButton.classList.add("pdf-next");
    this.pageLabel = document.createElement("span");
    this.pageLabel.className = "pdf-page-label";
    this.pageLabel.setAttribute("aria-live", "polite");
    this.pageLabel.textContent = "No page yet";

    const zoomGroup = document.createElement("div");
    zoomGroup.className = "pdf-zoom";
    this.zoomOut = button("Zoom out", {
      onClick: () => this.setZoom(this.zoom - ZOOM_STEP),
    });
    this.zoomOut.classList.add("pdf-zoom-out");
    this.zoomIn = button("Zoom in", {
      onClick: () => this.setZoom(this.zoom + ZOOM_STEP),
    });
    this.zoomIn.classList.add("pdf-zoom-in");
    this.zoomSlider = slider({
      label: "Page zoom",
      value: this.zoom,
      min: MIN_ZOOM,
      max: MAX_ZOOM,
      step: ZOOM_STEP,
      format: (value) => `${value}%`,
      onInput: (value) => {
        this.zoom = value;
        this.paintZoom();
        void this.render();
      },
    });
    this.zoomSlider.element.classList.add("pdf-zoom-slider");
    this.zoomLabel = document.createElement("span");
    this.zoomLabel.className = "pdf-zoom-label";
    zoomGroup.append(this.zoomOut, this.zoomSlider.element, this.zoomIn, this.zoomLabel);

    toolbar.append(this.prevButton, this.pageLabel, this.nextButton, zoomGroup);

    this.canvasWrap = document.createElement("div");
    this.canvasWrap.className = "pdf-canvas-wrap";
    this.status = document.createElement("p");
    this.status.className = "pdf-status";
    this.status.setAttribute("role", "status");
    this.canvas = document.createElement("canvas");
    this.canvas.className = "pdf-canvas";
    this.canvas.setAttribute("aria-label", "Original PDF page");
    this.canvas.hidden = true;
    this.canvasWrap.append(this.status, this.canvas);
    this.element.append(toolbar, this.canvasWrap);

    this.paintZoom();
    this.setControls(false);
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onResize);
    }
  }

  /** Show one PDF in the original page view, at a PDF page from 1. */
  async open(path: string, startPage = 1): Promise<void> {
    if (this.destroyed) return;
    this.loading = true;
    this.setControls(false);
    this.canvas.hidden = true;
    this.status.hidden = false;
    this.status.textContent = "Loading the original pages…";
    this.pageLabel.textContent = "Loading";
    this.viewPath = path;
    this.renderRun += 1;
    this.cancelRender();
    if (this.doc) {
      const old = this.doc;
      this.doc = null;
      void old.loadingTask.destroy().catch(() => undefined);
    }
    try {
      const raw = await api.readPdf(path);
      if (this.destroyed || this.viewPath !== path) return;
      const bytes = asBytes(raw);
      GlobalWorkerOptions.workerSrc = workerUrl;
      const doc = await getDocument({ data: bytes }).promise;
      if (this.destroyed || this.viewPath !== path) {
        void doc.loadingTask.destroy().catch(() => undefined);
        return;
      }
      this.doc = doc;
      this.page = Math.min(Math.max(1, Math.floor(startPage)), Math.max(1, doc.numPages));
      this.zoom = 100;
      this.zoomSlider.set(100);
      this.paintZoom();
      this.setControls(true);
      this.status.hidden = true;
      this.canvas.hidden = false;
      await this.render();
    } catch (error) {
      if (this.destroyed || this.viewPath !== path) return;
      this.doc = null;
      this.canvas.hidden = true;
      this.status.hidden = false;
      this.status.textContent = `Cannot show the original pages. ${plainReason(error)}`;
      this.pageLabel.textContent = "Unavailable";
      this.setControls(false);
    } finally {
      this.loading = false;
    }
  }

  /** Move one page forward or back. */
  async step(delta: number): Promise<void> {
    const doc = this.doc;
    if (!doc || this.loading) return;
    const next = Math.min(Math.max(1, this.page + delta), doc.numPages);
    if (next === this.page) return;
    this.page = next;
    await this.render();
  }

  /** True while this view has an open PDF document. */
  isOpen(): boolean {
    return this.doc !== null;
  }

  private setZoom(value: number): void {
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value)));
    if (next === this.zoom) return;
    this.zoom = next;
    this.zoomSlider.set(next);
    this.paintZoom();
    void this.render();
  }

  private paintZoom(): void {
    this.zoomLabel.textContent = `${this.zoom}%`;
  }

  private setControls(enabled: boolean): void {
    const doc = this.doc;
    this.prevButton.disabled = !enabled || !doc || this.page <= 1;
    this.nextButton.disabled = !enabled || !doc || this.page >= doc.numPages;
    this.zoomOut.disabled = !enabled || this.zoom <= MIN_ZOOM;
    this.zoomIn.disabled = !enabled || this.zoom >= MAX_ZOOM;
    this.zoomSlider.setDisabled(!enabled);
  }

  private cancelRender(): void {
    if (this.renderTask) {
      try {
        this.renderTask.cancel();
      } catch {
        // The task may already be done.
      }
      this.renderTask = null;
    }
  }

  private async render(): Promise<void> {
    const doc = this.doc;
    if (!doc || this.destroyed) return;
    const run = ++this.renderRun;
    const pageNumber = this.page;
    this.cancelRender();
    this.status.hidden = false;
    this.status.textContent = `Drawing page ${pageNumber} of ${doc.numPages}…`;
    this.pageLabel.textContent = `Page ${pageNumber} of ${doc.numPages}`;
    this.setControls(true);
    try {
      const page = await doc.getPage(pageNumber);
      if (this.destroyed || run !== this.renderRun) return;
      const base = page.getViewport({ scale: 1 });
      const available = Math.max(240, this.canvasWrap.clientWidth - 28);
      const fit = Math.min(2.2, Math.max(0.25, available / base.width));
      const viewport = page.getViewport({ scale: fit * (this.zoom / 100) });
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      this.canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      this.canvas.style.width = `${Math.floor(viewport.width)}px`;
      this.canvas.style.height = `${Math.floor(viewport.height)}px`;
      const context = this.canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("The page canvas is not available.");
      const paper = getComputedStyle(this.element).getPropertyValue("--paper").trim();
      context.save();
      context.fillStyle = paper || "Canvas";
      context.fillRect(0, 0, this.canvas.width, this.canvas.height);
      context.restore();
      const task = page.render({
        canvas: this.canvas,
        canvasContext: context,
        viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      });
      this.renderTask = task;
      await task.promise;
      this.renderTask = null;
      if (this.destroyed || run !== this.renderRun) return;
      this.canvas.hidden = false;
      this.status.hidden = true;
      this.setControls(true);
    } catch (error) {
      if (this.destroyed || run !== this.renderRun) return;
      const name = error instanceof Error ? error.name : "";
      if (name === "RenderingCancelledException") return;
      this.status.hidden = false;
      this.status.textContent = `Cannot show page ${pageNumber}. ${plainReason(error)}`;
      this.canvas.hidden = true;
    }
  }

  private readonly onResize = (): void => {
    if (this.visible && this.doc) void this.render();
  };

  /** Set by the reader so a resize redraws only the visible view. */
  visible = false;

  destroy(): void {
    this.destroyed = true;
    this.renderRun += 1;
    this.cancelRender();
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this.onResize);
    }
    if (this.doc) {
      const old = this.doc;
      this.doc = null;
      void old.loadingTask.destroy().catch(() => undefined);
    }
    this.element.replaceChildren();
  }
}
