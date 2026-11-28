export type FormValue = string | number | boolean | null | undefined;

// A lone UTF-16 surrogate makes encodeURIComponent throw; replace it, as
// String#toWellFormed does (ES2024, newer than this project's target).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// encodeURIComponent leaves ! ' ( ) * as they are; RFC 3986 reserves them, and the
// qs package (which built these strings before) encodes them.
function encodeComponent(value: string): string {
  return encodeURIComponent(value.replace(LONE_SURROGATE, '\uFFFD'))
    .replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * Encodes flat parameters as `key=value&...`, for form bodies and query strings.
 *
 * The result is the same as `qs.stringify` gave for these parameters: RFC 3986
 * percent-encoding (spaces as %20), `undefined` values left out, and `null` values
 * as an empty value. It must stay that way: LG checks signatures made over some of
 * these strings (the OAuth token requests).
 */
export function formEncode(params: Record<string, FormValue>, options: { addQueryPrefix?: boolean } = {}): string {
  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => encodeComponent(key) + '=' + encodeComponent(value === null ? '' : String(value)))
    .join('&');

  return options.addQueryPrefix && query ? '?' + query : query;
}
