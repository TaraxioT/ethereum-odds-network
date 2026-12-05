// Typed errors for the Uniswap integration, so callers can tell "no route" from
// "try again later" from "the API sent something we refuse to sign".

export class UniswapError extends Error {
  override name = 'UniswapError';
  constructor(
    message: string,
    readonly status?: number,
    readonly errorCode?: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

/** The API found no pool path for the pair and amount (404 NoRouteFoundError). */
export class NoRouteFound extends UniswapError {
  override name = 'NoRouteFound';
}

/** No answer within the time limit, after retries. */
export class UniswapTimeout extends UniswapError {
  override name = 'UniswapTimeout';
}

/** Still rate limited (429) after backing off. */
export class UniswapRateLimited extends UniswapError {
  override name = 'UniswapRateLimited';
}

/** The response was missing fields or named a target we do not trust; nothing was signed. */
export class UniswapBadResponse extends UniswapError {
  override name = 'UniswapBadResponse';
}

/** A swap or bet transaction was mined but reverted, or did not deliver what was quoted. */
export class SwapFailed extends UniswapError {
  override name = 'SwapFailed';
}
