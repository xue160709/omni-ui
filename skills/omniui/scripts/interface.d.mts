// Declarations for the adjacent, dependency-free interface.mjs. Parsed attributes
// are strings, including live sequence numbers. Only validated fields are required.
export type Visibility = "default" | "conditional" | "demand" | "forbidden"
export type InterfaceRow = Readonly<{
  kind: "Interface"
  version: "1"
  revision: string
  id?: never
  label?: never
  detail?: never
}>
type Named = { id: string; label?: string }
export type CapabilityRow = Readonly<
  Named & {
    kind: "Capability"
    page?: string
    input?: string
    search?: string
    returns?: string
    detail?: string
    visibility?: Visibility
  }
>
export type ControlRow = Readonly<
  Named & {
    kind: "Control"
    page: string
    component: string
    role: string
    effect: string
    visibility?: Visibility
    detail?: never
  }
>
export type TemplateRow = Readonly<
  Named & {
    kind: "Template"
    page?: string
    key?: string
    selection?: string
    detail?: never
  }
>
export type ActionRow = Readonly<
  Named & {
    kind: "Action"
    ref: string
    input?: string
    effect: string
    confirm: "required" | "none"
    visibility?: Visibility
    detail?: never
  }
>
export type LookupRow = Readonly<
  Named & {
    kind: "Lookup"
    input?: string
    returns?: string
    detail?: never
  }
>
export type PageRow = CapabilityRow | ControlRow | TemplateRow | ActionRow
export type StaticRow = InterfaceRow | PageRow | LookupRow
export type StaticDocument = readonly [InterfaceRow, ...(PageRow | LookupRow)[]]

type Frame = { revision?: string; window?: string; epoch?: string; seq?: string; selected?: string }
export type LiveRow = Readonly<Frame & { kind: "Live"; page?: string; count?: string }>
export type DeltaRow = Readonly<Frame & { kind: "Delta"; base?: string }>
export type ItemRow = Readonly<Named & { kind: "Item"; ref?: string; due?: string; version?: string }>
export type DynamicRow = LiveRow | DeltaRow | ItemRow

export function safePath(path: string): string
export function entry(text: string): string | undefined
export function parse(text: string, live?: false): StaticDocument
export function parse(text: string, live: true): readonly DynamicRow[]
export function parse(text: string, live: boolean): StaticDocument | readonly DynamicRow[]

type Awaitable<T> = T | PromiseLike<T>
export type EntityId = string | number
export interface ContextTarget {
  id: EntityId
  version: string | number
  label?: string
  due?: string
}
export interface ContextOptions {
  intent?: string
  collaboration?: boolean
  allowed?: readonly string[]
  disclose?: readonly ("label" | "due")[]
}
export interface PageContext {
  page: string
  controls: PageRow[]
  targets: ContextTarget[]
}
export interface Catalog {
  revision: string
  summary(): { id: string; label: string | undefined; page: string | undefined }[]
  find(intent: string): CapabilityRow[]
  context<T extends ContextTarget>(page: string, targets: readonly T[], options?: ContextOptions): PageContext
}
export interface InterfaceIndex extends Catalog {
  rows: StaticDocument
  detail(id: string, permitted: (id: string) => Awaitable<boolean>): Promise<StaticDocument>
}
export function catalog(rows: StaticDocument): Catalog
export function discover(read: (path: string) => Awaitable<string>): Promise<InterfaceIndex>

export type SearchValue = string | number | boolean
export type SearchFilters = Readonly<Record<string, SearchValue>>
export interface SearchPolicy {
  filters: readonly string[]
  returns?: readonly string[]
  allowEmpty?: boolean
}
export function supports(filters: unknown, declared: string | undefined, policy?: SearchPolicy): boolean

export interface QueryPage<Row extends { readonly id: EntityId } = { readonly id: EntityId }> {
  items: readonly Row[]
  /** A nonnegative safe integer, or null/absent at the end. */
  next?: number | null
}
export interface SearchHost<F extends object & { [K in keyof F]: SearchValue } = SearchFilters> {
  policies: Readonly<Record<string, SearchPolicy | undefined>>
  /** Synchronous identity of the current grant. Nullish scopes deny access. */
  scope: () => string | number | boolean | bigint | symbol | null | undefined
  canRead: (id: string) => Awaitable<boolean>
  query: (id: string, filters: F) => Awaitable<QueryPage>
}
type NavigationHost = Partial<Omit<SearchHost, "query">> & { query?: never }
export type SearchItem = { id: EntityId; [field: string]: SearchValue | undefined }
type NoResults = { items?: never; next?: never }
export type SearchResult =
  | (NoResults & { status: "unknown" | "denied" | "unsupported" | "unavailable" })
  | (NoResults & { status: "navigate"; page: string | undefined })
  | { status: "empty"; items: []; next: null }
  | { status: "more"; items: []; next: number }
  | { status: "found"; items: [SearchItem]; next: null }
  | { status: "choose"; items: [SearchItem, ...SearchItem[]]; next: number }
  | { status: "choose"; items: [SearchItem, SearchItem, ...SearchItem[]]; next: null }
export function search<F extends object & { [K in keyof F]: SearchValue }>(
  index: Pick<Catalog, "find">,
  id: string,
  filters: F extends readonly unknown[] ? never : F,
  host: SearchHost<F> | NavigationHost,
): Promise<SearchResult>
