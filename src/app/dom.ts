type Child = Node | string | number | null | undefined | false;
type Children = Child | Children[];
type Attrs = Record<string, string | number | boolean | null | undefined | ((event: Event) => void)>;

function fill(el: Element, attrs: Attrs, children: Child[]): void {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(name.slice(2), value);
    else el.setAttribute(name, value === true ? '' : String(value));
  }
  // Text always goes in as text nodes, so text from pull requests can never become markup.
  for (const child of children) if (child !== null && child !== undefined && child !== false) el.append(typeof child === 'object' ? child : String(child));
}

function flatten(children: Children[], out: Child[] = []): Child[] {
  for (const child of children) {
    if (Array.isArray(child)) flatten(child, out);
    else out.push(child);
  }
  return out;
}

/** Makes an HTML element. Attributes starting with `on` add listeners. */
export function h(tag: string, attrs: Attrs = {}, ...children: Children[]): HTMLElement {
  const el = document.createElement(tag);
  fill(el, attrs, flatten(children));
  return el;
}

/** Makes an SVG element. */
export function s(tag: string, attrs: Attrs = {}, ...children: Children[]): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  fill(el, attrs, flatten(children));
  return el;
}
