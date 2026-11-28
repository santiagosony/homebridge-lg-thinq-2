import { describe, expect, test } from '@jest/globals';
import qs from 'qs';
import { formEncode, type FormValue } from './formEncode.js';

// LG checks signatures made over some of these strings, so the result must stay
// exactly what qs.stringify gave before qs was replaced (qs is a dev dependency
// only for this comparison).
const AWKWARD = [
  '',
  'plain',
  'with space',
  'reserved !\'()*',
  'unreserved -._~',
  'delimiters &=?#/:;,+@$[]{}|\\^`"<>%',
  'lgaccount.lgsmartthinq:/',
  'login request / user_id : test@example.com / third_party : null / svc_list : SVC202,SVC710 / 3rd_service : ',
  'Thu, 28 Nov 2026 17:48:23 +0000',
  'A:T1:es,B:T2:es',
  'ñandú é ü 漢字 🙂',
  'base64+/=token',
  'line\nbreak\ttab',
];

const PARAMS: Record<string, FormValue>[] = [
  {},
  { a: 'b' },
  ...AWKWARD.map(value => ({ value })),
  Object.fromEntries(AWKWARD.map((value, index) => ['key ' + index + ' !*', value])),
  { number: 42, zero: 0, negative: -1.5, yes: true, no: false },
  { kept: 'x', empty: '', nothing: null },
  // Shapes the sign-in sends.
  { code: null, grant_type: 'authorization_code', redirect_uri: 'lgaccount.lgsmartthinq:/' },
  { grant_type: 'refresh_token', refresh_token: 'made-up-refresh-token' },
  { user_auth2: 'a1b2c3', password_hash_prameter_flag: 'Y', svc_list: 'SVC202,SVC710', third_party: 'google' },
  { kind: 'oauth2', timestamp: '/emp/oauth2/authorize/empsession?a=b\nThu, 28 Nov 2026 17:48:23 +0000', key_name: 'OAUTH_SECRETKEY', sever_type: 'OP' },
];

describe('formEncode', () => {
  test.each(PARAMS.map(params => ({ name: JSON.stringify(params), params })))('matches qs.stringify for $name', ({ params }) => {
    expect(formEncode(params)).toBe(qs.stringify(params));
    expect(formEncode(params, { addQueryPrefix: true })).toBe(qs.stringify(params, { addQueryPrefix: true }));
  });

  test('leaves out undefined values, as qs did', () => {
    expect(formEncode({ a: undefined, b: 'x' })).toBe('b=x');
    expect(formEncode({ a: undefined }, { addQueryPrefix: true })).toBe('');
  });

  test('encodes spaces as %20 and reserved characters, as RFC 3986', () => {
    expect(formEncode({ 'a b': 'c d!\'()*' })).toBe('a%20b=c%20d%21%27%28%29%2A');
  });

  test('does not throw on a lone UTF-16 surrogate', () => {
    expect(formEncode({ value: 'a\uD800b' })).toBe('value=a%EF%BF%BDb');
  });
});
