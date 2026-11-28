import crypto from 'crypto';
import { DateTime } from 'luxon';
import { URL } from 'url';
import { AuthenticationError, ManualProcessNeededErrorCode, TokenError } from '../errors/index.js';
import * as constants from './constants.js';
import { Gateway } from './Gateway.js';
import { formEncode } from './formEncode.js';
import { BROWSER_USER_AGENT, requestClient } from './request.js';
import { Session } from './Session.js';
import { Logger } from 'homebridge';
import { createNoopLogger } from './noopLogger.js';
import { describeError } from './errorFormat.js';

function recordValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function stringValue(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }

  if (typeof value === 'number') {
    return value.toString();
  }

  return null;
}

function authResponseData(err: unknown): Record<string, unknown> | null {
  const response = recordValue(err)?.response;
  return recordValue(recordValue(response)?.data);
}

function errorCause(err: unknown): unknown {
  return recordValue(err)?.cause;
}

export function authErrorCode(err: unknown): string | null {
  const data = authResponseData(err);
  const error = recordValue(data?.error);

  return stringValue(error?.code)
    || stringValue(data?.resultCode)
    || stringValue(recordValue(err)?.code)
    || (errorCause(err) ? authErrorCode(errorCause(err)) : null);
}

export function authErrorMessage(err: unknown, fallback: string): string {
  const data = authResponseData(err);
  const error = recordValue(data?.error);

  return stringValue(error?.message)
    || stringValue(data?.message)
    || stringValue(data?.error_description)
    || stringValue(data?.returnMsg)
    || (err instanceof Error ? stringValue(err.message) : null)
    || (errorCause(err) ? authErrorMessage(errorCause(err), fallback) : null)
    || fallback;
}

// A base64 HMAC signature, as returned by LG's sign-in service (28 characters for HMAC-SHA1).
const EMP_SIGNATURE_PATTERN = /^[A-Za-z0-9+/]{16,128}={0,2}$/;

export const SIGN_IN_UNLOCK_MESSAGE = 'LG has locked sign-in for this account and asks to unlock it '
  + '(LG message: "Need Sign-In Unlock"). This usually happens after several failed sign-ins or a sign-in '
  + 'from a new device. Sign in to the LG ThinQ app or to your LG account on the LG website and complete '
  + 'the verification LG asks for, then try again. You can also get a refresh token with the "thinq auth" '
  + 'command, which uses the LG sign-in page.';

// LG answers a sign-in to a locked account with an error message that starts with
// "Need Sign-In Unlock", followed by colon-separated fields:
// "Need Sign-In Unlock:<code>:<masked account id>:<flag>". Only the prefix is matched,
// and the fields are never shown, because one of them identifies the account.
const SIGN_IN_UNLOCK_PATTERN = /^\s*need\s+sign[\s-]?in\s+unlock\s*(?::|$)/i;

export function isSignInUnlockRequired(message: string | null | undefined): boolean {
  return typeof message === 'string' && SIGN_IN_UNLOCK_PATTERN.test(message);
}

function authError(context: string, err: unknown): AuthenticationError {
  const message = authErrorMessage(err, 'Request failed.');
  const error = new AuthenticationError(`${context}: ${message}`);
  (error as Error & { cause?: unknown }).cause = err;

  return error;
}

/**
 * Handles authentication with the LG ThinQ API.
 * This class manages login, token refresh, and user session handling.
 */
export class Auth {
  /**
   * The base URL for the LG API, determined by the user's country code.
   */
  public lgeapi_url: string;

  /**
   * Creates a new `Auth` instance.
   *
   * @param gateway - The `Gateway` instance containing API endpoint information.
   * @param logger - The logger instance for logging debug and error messages.
   */
  public constructor(
    protected gateway: Gateway,
    public logger: Logger = createNoopLogger(),
  ) {
    this.lgeapi_url = `https://${this.gateway.country_code.toLowerCase()}.lgeapi.com/`;
  }

  /**
   * Logs in to the LG ThinQ API using the provided username and password.
   *
   * @param username - The user's username.
   * @param password - The user's password.
   * @returns A promise that resolves with a `Session` instance.
   */
  public async login(username: string, password: string) {
    // get signature and timestamp in login form
    const hash = crypto.createHash('sha512');

    return this.loginStep2(username, hash.update(password).digest('hex'));
  }

  /**
   * Performs the second step of the login process using an encrypted password.
   *
   * @param username - The user's username.
   * @param encrypted_password - The encrypted password.
   * @param extra_headers - Optional additional headers for the request.
   * @returns A promise that resolves with a `Session` instance.
   */
  public async loginStep2(username: string, encrypted_password: string, extra_headers?: any) {
    const headers: Record<string, string> = this.defaultEmpHeaders;

    const preLoginData = {
      'user_auth2': encrypted_password,
      'log_param': 'login request / user_id : ' + username + ' / third_party : null / svc_list : SVC202,SVC710 / 3rd_service : ',
    };
    const preLogin = await requestClient.post(this.gateway.login_base_url + 'preLogin', formEncode(preLoginData), { headers })
      .then(res => res.data)
      .catch(err => {
        throw authError('LG pre-login failed', err);
      });

    headers['X-Signature'] = preLogin.signature;
    headers['X-Timestamp'] = preLogin.tStamp;

    const data = {
      'user_auth2': preLogin.encrypted_pw,
      'password_hash_prameter_flag': 'Y',
      'svc_list': 'SVC202,SVC710', // SVC202=LG SmartHome, SVC710=EMP OAuth
      ...extra_headers,
    };

    // try login with username and hashed password
    const loginUrl = this.gateway.emp_base_url + 'emp/v2.0/account/session/' + encodeURIComponent(username);
    const account = await requestClient.post(loginUrl, formEncode(data), { headers }).then(res => res.data.account).catch(err => {
      const code = authErrorCode(err);
      const message = authErrorMessage(err, 'LG account login failed.');

      if (code === 'MS.001.03') {
        throw new AuthenticationError('Your account was already used to registered in ' + message + '.');
      }

      if (isSignInUnlockRequired(message)) {
        throw new AuthenticationError(SIGN_IN_UNLOCK_MESSAGE);
      }

      throw new AuthenticationError(message);
    });

    const timestamp = DateTime.utc().toRFC2822();
    const empData = {
      account_type: account.userIDType,
      client_id: constants.CLIENT_ID,
      country_code: account.country,
      redirect_uri: 'lgaccount.lgsmartthinq:/',
      response_type: 'code',
      state: '12345',
      username: account.userID,
    };
    const empUrl = new URL('https://emp-oauth.lgecloud.com/emp/oauth2/authorize/empsession?' + formEncode(empData));
    const signature = await this.requestEmpSignature(`${empUrl.pathname}${empUrl.search}\n${timestamp}`);
    const empHeaders = {
      'lgemp-x-app-key': constants.OAUTH_CLIENT_KEY,
      'lgemp-x-date': timestamp,
      'lgemp-x-session-key': account.loginSessionID,
      'lgemp-x-signature': signature,
      'Accept': 'application/json',
      'X-Device-Type': 'M01',
      'X-Device-Platform': 'ADR',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Access-Control-Allow-Origin': '*',
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept-Language': 'en-US,en;q=0.9',

      'User-Agent': BROWSER_USER_AGENT,
    };
    // create emp session and get access token
    const authorize = await requestClient.get(empUrl.href, {
      headers: empHeaders,
    }).then(res => res.data).catch(err => {
      throw authError('LG OAuth authorization failed', err);
    });
    if (authorize.status !== 1) {
      throw new TokenError(authorize.message || authorize);
    }

    const redirect_uri = new URL(authorize.redirect_uri);

    const tokenData = {
      code: redirect_uri.searchParams.get('code'),
      grant_type: 'authorization_code',
      redirect_uri: empData.redirect_uri,
    };

    const requestUrl = '/oauth/1.0/oauth2/token?' + formEncode(tokenData);

    const res = await requestClient.post(
      redirect_uri.searchParams.get('oauth2_backend_url') + 'oauth/1.0/oauth2/token',
      formEncode(tokenData),
      {
        headers: {
          'x-lge-app-os': 'ADR',
          'x-lge-appkey': constants.CLIENT_ID,
          'x-lge-oauth-signature': this.signature(`${requestUrl}\n${timestamp}`, constants.OAUTH_SECRET_KEY),
          'x-lge-oauth-date': timestamp,
          'Accept': 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      },
    ).catch(err => {
      throw authError('LG token exchange failed', err);
    });
    const token = res.data;

    this.lgeapi_url = token.oauth2_backend_url || this.lgeapi_url;

    return new Session(
      token.access_token,
      token.refresh_token,
      Session.expiryTimestampFromExpiresIn(parseInt(token.expires_in, 10)),
    );
  }

  /**
   * Retrieves the default headers for EMP requests.
   */
  public get defaultEmpHeaders() {
    return {
      'Accept': 'application/json',
      'X-Application-Key': constants.APPLICATION_KEY,
      'X-Client-App-Key': constants.CLIENT_ID,
      'X-Lge-Svccode': 'SVC709',
      'X-Device-Type': 'M01',
      'X-Device-Platform': 'ADR',
      'X-Device-Language-Type': 'IETF',
      'X-Device-Publish-Flag': 'Y',
      'X-Device-Country': this.gateway.country_code,
      'X-Device-Language': this.gateway.language_code,
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'Access-Control-Allow-Origin': '*',
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept-Language': 'en-US,en;q=0.9',
    };
  }

  /**
   * Handles new terms and conditions that require user agreement.
   *
   * @param accessToken - The access token for the session.
   */
  /**
   * Accepts the LG terms that the account has not accepted yet, which LG requires
   * before it answers API requests again.
   *
   * @returns The accepted terms as `type:id:language` entries; empty if none were pending.
   */
  public async handleNewTerm(accessToken: string): Promise<string[]> {
    const showTermUrl = 'common/showTerms?callback_url=lgaccount.lgsmartthinq:/updateTerms'
      + '&country=' + encodeURIComponent(this.gateway.country_code)
      + '&language=' + encodeURIComponent(this.gateway.language_code)
      + '&division=ha:T20&terms_display_type=3&svc_list=SVC202';
    const showTermHtml = await requestClient.get(this.gateway.login_base_url + showTermUrl, {
      headers: {
        'X-Login-Session': accessToken,
      },
    }).then(res => res.data);

    const headers = {
      ...this.defaultEmpHeaders,
      'X-Login-Session': accessToken,
      'X-Signature': showTermHtml.match(/signature[\s]+:[\s]+"([^"]+)"/)[1],
      'X-Timestamp': showTermHtml.match(/tStamp[\s]+:[\s]+"([^"]+)"/)[1],
    };

    const accountTermUrl = 'emp/v2.0/account/user/terms?opt_term_cond=001&term_data=SVC202&itg_terms_use_flag=Y&dummy_terms_use_flag=Y';
    const accountTerms = (await requestClient.get(this.gateway.emp_base_url + accountTermUrl, { headers })
      .then(res => {
        return res.data.account?.terms;
      }))
      .map((term: any) => {
        return term.termsID;
      });

    const termInfoUrl = 'emp/v2.0/info/terms?opt_term_cond=001&only_service_terms_flag=&itg_terms_use_flag=Y&term_data=SVC202';
    const infoTerms = await requestClient.get(this.gateway.emp_base_url + termInfoUrl, { headers }).then(res => {
      return res.data.info.terms;
    });

    const newTerms: string[] = infoTerms.filter((term: any) => {
      return accountTerms.indexOf(term.termsID) === -1;
    }).map((term: any) => {
      return [term.termsType, term.termsID, term.defaultLang].join(':');
    });

    if (newTerms.length) {
      const updateAccountTermUrl = 'emp/v2.0/account/user/terms';
      await requestClient.post(this.gateway.emp_base_url + updateAccountTermUrl, formEncode({ terms: newTerms.join(',') }), {
        headers,
      });
    }

    return newTerms;
  }

  /**
   * Retrieves the JSession ID for ThinQ v1 API compatibility.
   *
   * @param accessToken - The access token for the session.
   * @returns A promise that resolves with the JSession ID.
   */
  public async getJSessionId(accessToken: string) {
    // login to old gateway also - thinq v1
    const memberLoginUrl = this.gateway.thinq1_url + 'member/login';
    const memberLoginHeaders = {
      'x-thinq-application-key': 'wideq',
      'x-thinq-security-key': 'nuts_securitykey',
      'Accept': 'application/json',
      'x-thinq-token': accessToken,
    };
    const memberLoginData = {
      countryCode: this.gateway.country_code,
      langCode: this.gateway.language_code,
      loginType: 'EMP',
      token: accessToken,
    };

    return await requestClient.post(memberLoginUrl, { lgedmRoot: memberLoginData }, {
      headers: memberLoginHeaders,
    })
      .then(res => res.data)
      .then(data => data.lgedmRoot.jsessionId)
      .catch(err => {
        this.logger.debug(
          err.message.startsWith(ManualProcessNeededErrorCode)
            ? 'Please open the native LG App and sign in to your account to see what happened,'
            + ' maybe new agreement need your accept. Then try restarting Homebridge.'
            : err.message,
        );
        this.logger.debug(describeError(err, { stack: true }));
        this.logger.info('Failed to login to old thinq v1 gateway. See debug logs for more details. Continuing anyways.');
      });
  }

  /**
   * Refreshes the access token using the refresh token.
   *
   * @param session - The current `Session` instance.
   * @returns A promise that resolves with the updated `Session` instance.
   */
  public async refreshNewToken(session: Session) {
    try {
      const gateway = await requestClient.post('https://kic.lgthinq.com:46030/api/common/gatewayUriList', {
        lgedmRoot: {
          countryCode: this.gateway.country_code,
          langCode: this.gateway.language_code,
        },
      }, {
        headers: {
          'Accept': 'application/json',
          'x-thinq-application-key': 'wideq',
          'x-thinq-security-key': 'nuts_securitykey',
        },
      }).then(res => res.data.lgedmRoot);

      this.lgeapi_url = gateway.oauthUri + '/';
    } catch (err) {
      // ignore this error
    }

    const tokenUrl = this.lgeapi_url + 'oauth/1.0/oauth2/token';
    const data = {
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
    };

    const timestamp = DateTime.utc().toRFC2822();

    const requestUrl = '/oauth/1.0/oauth2/token' + formEncode(data, { addQueryPrefix: true });
    const signature = this.signature(`${requestUrl}\n${timestamp}`, constants.OAUTH_SECRET_KEY);

    const headers = {
      'x-lge-app-os': 'ADR',
      'x-lge-appkey': constants.CLIENT_ID,
      'x-lge-oauth-signature': signature,
      'x-lge-oauth-date': timestamp,
      'Accept': 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    const resp = await requestClient.post(tokenUrl, formEncode(data), { headers }).then(resp => resp.data);

    session.newTokenFromExpiresIn(resp.access_token, parseInt(resp.expires_in, 10));

    return session;
  }

  /**
   * Retrieves the user's unique number from the LG API.
   *
   * @param accessToken - The access token for the session.
   * @returns A promise that resolves with the user's unique number.
   */
  public async getUserNumber(accessToken: string) {
    const profileUrl = this.lgeapi_url + 'users/profile';
    const timestamp = DateTime.utc().toRFC2822();
    const signature = this.signature(`/users/profile\n${timestamp}`, constants.OAUTH_SECRET_KEY);

    const headers = {
      'Accept': 'application/json',
      'Authorization': 'Bearer ' + accessToken,
      'X-Lge-Svccode': 'SVC202',
      'X-Application-Key': constants.APPLICATION_KEY,
      'lgemp-x-app-key': constants.CLIENT_ID,
      'X-Device-Type': 'M01',
      'X-Device-Platform': 'ADR',
      'x-lge-oauth-date': timestamp,
      'x-lge-oauth-signature': signature,
    };

    const resp = await requestClient.get(profileUrl, { headers }).then(resp => resp.data);
    if (resp.status === 2) {
      throw new AuthenticationError(resp.message);
    }

    return resp.account.userNo as string;
  }

  /**
   * Constructs the login URL for the LG ThinQ API.
   *
   * @returns The login URL.
   */
  public async getLoginUrl() {
    const params = {
      country: this.gateway.country_code,
      language: this.gateway.language_code,
      client_id: constants.CLIENT_ID,
      svc_list: constants.SVC_CODE,
      svc_integrated: 'Y',
      redirect_uri: 'lgaccount.lgsmartthinq:/',
      show_thirdparty_login: 'LGE,MYLG,GGL,AMZ,FBK,APPL',
      division: 'ha:T20',
      callback_url: 'lgaccount.lgsmartthinq:/',
      oauth2State: '12345',
      show_select_country: 'N',
    };

    return this.gateway.login_base_url + 'login/signIn' + formEncode(params, { addQueryPrefix: true });
  }

  /**
   * Generates a signature for API requests.
   *
   * @param message - The message to sign.
   * @param secret - The secret key used for signing.
   * @returns The generated signature.
   */
  /**
   * Has LG's sign-in service sign an EMP OAuth request.
   *
   * LG removed the `searchKey` endpoint, which returned the signing secret to the
   * client (it answers HTTP 404 in every region), and now signs the message on its
   * server, as LG's own sign-in page does. The parameters, including LG's
   * `sever_type` spelling, are the ones that page sends.
   *
   * @param message - The request path and query, a new line, and the RFC 2822 date.
   * @returns The base64 HMAC signature for the `lgemp-x-signature` header.
   */
  public async requestEmpSignature(message: string): Promise<string> {
    const signatureUrl = this.gateway.login_base_url + 'signature?' + formEncode({
      kind: 'oauth2',
      timestamp: message,
      key_name: 'OAUTH_SECRETKEY',
      sever_type: 'OP',
    });
    const body = await requestClient.get(signatureUrl, {
      headers: { 'Accept': 'text/plain, */*' },
      responseType: 'text',
      transformResponse: [(data: unknown) => data],
    }).then(res => res.data).catch(err => {
      throw authError('LG OAuth signature request failed', err);
    });

    const signature = typeof body === 'string' ? body.trim() : '';
    if (!EMP_SIGNATURE_PATTERN.test(signature)) {
      throw new AuthenticationError('LG OAuth signature request failed: unexpected response from the LG sign-in service.');
    }
    return signature;
  }

  protected signature(message: string, secret: string) {
    return crypto.createHmac('sha1', Buffer.from(secret)).update(message).digest('base64');
  }
}
