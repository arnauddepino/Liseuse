declare module '*/foliate/view.js' {
  export const makeBook: (file: Blob | File | string) => Promise<any>
  export class View extends HTMLElement {
    book: any
    renderer: any
    lastLocation: any
    isFixedLayout: boolean
    history: any
    open(book: any): Promise<void>
    close(): void
    init(opts: { lastLocation?: string; showTextStart?: boolean }): Promise<void>
    goTo(target: any): Promise<any>
    goToFraction(f: number): Promise<void>
    goLeft(): Promise<void>
    goRight(): Promise<void>
    prev(d?: number): Promise<void>
    next(d?: number): Promise<void>
    addAnnotation(a: { value: string; [k: string]: any }, remove?: boolean): Promise<any>
    deleteAnnotation(a: { value: string }): Promise<any>
    getCFI(index: number, range?: Range): string
    resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range }
    resolveNavigation(target: any): { index: number; anchor: any }
    getSectionFractions(): number[]
    getTOCItemOf(target: any): Promise<any>
    search(opts: any): AsyncGenerator<any>
    clearSearch(): void
    deselect(): void
  }
}
declare module '*/foliate/overlayer.js' {
  export class Overlayer {
    static highlight: any
    static underline: any
    static squiggly: any
    static strikethrough: any
    static outline: any
  }
}
declare module '*/foliate/ui/tree.js' {
  export const createTOCView: (toc: any[], onclick: (href: string) => void) => { element: HTMLElement; setCurrentHref: (href: string) => void }
}

/** Numéro de version de l'appli (package.json), injecté par Vite. */
declare const __APP_VERSION__: string
declare module '*/foliate/epubcfi.js' {
  export const joinIndir: (...xs: string[]) => string
  export const fromRange: (range: Range, filter?: unknown) => string
  export const compare: (a: string, b: string) => number
  export const fake: { fromIndex: (i: number) => string; toIndex: (parts: unknown) => number }
}

declare module '*/foliate/progress.js' {
  export class TOCProgress {
    init(o: { toc: unknown[]; ids: string[]; splitHref: (h: string) => unknown; getFragment: (doc: Document, id: string) => unknown }): Promise<void>
    getProgress(index: number, range?: Range): { label?: string; href?: string } | undefined
  }
}

declare module '*/foliate/text-scale.js' {
  export const scaleCSS: (css: string) => string
  export const scaleHTML: (html: string) => string
  export const textScaleRules: (percent: number) => string
  export const BASE_SIZE: number
  export const dominantSize: (pairs: Iterable<[number, number]>) => number
  export const harmonizedPercent: (percent: number, base: number) => number
}
