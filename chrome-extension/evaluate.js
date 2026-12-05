/**
 * The two ways `evaluate` runs code, kept free of `chrome.*` so they can be
 * tested against a real Chromium outside the extension.
 *
 * Contract shared by both: when the code's value is a thenable (a Promise
 * from any realm, an async IIFE, `fetch(...)`, a library thenable), evaluate
 * settles it and returns what it settled to — never the Promise object
 * itself, which serializes to `{}` and reads as a successful empty result.
 * A rejection surfaces as an error, like a throw.
 */

/**
 * Runs in the page's MAIN world via chrome.scripting.executeScript, which
 * re-creates this function from its source — so it must stay self-contained.
 *
 * The code runs at most once. Its form is chosen BEFORE it runs, by compiling
 * only — never by catching an error from running it: a SyntaxError can also
 * be thrown at run time (`JSON.parse("bad")`), and retrying on it would
 * repeat whatever the code had already done.
 *   1. an expression (incl. `await`)        → its value
 *   2. a script without top-level return    → its completion value, like eval
 *      / await (compiles in a class static block, which forbids both)
 *   3. an async function body               → what it returns
 * Strict-mode-only rejects (`with`, legacy octals) skip 2 and run as 3.
 */
export async function mainWorldEval(code) {
  const message = (e) => (e && e.message) || String(e);
  const isCsp = (e) => e instanceof EvalError || /unsafe-eval|Content Security Policy/i.test(String(e && e.message));
  const AF = Object.getPrototypeOf(async function () {}).constructor;
  // Compile only: the function, or the SyntaxError. A CSP block is rethrown.
  const compile = (make) => {
    try { return { fn: make() }; } catch (e) { if (isCsp(e)) throw e; return { error: e }; }
  };
  let run;
  try {
    const asExpression = compile(() => new AF(`return (${code.replace(/[;\s]+$/, '')}\n);`));
    if (asExpression.fn) {
      run = asExpression.fn;
    } else if (compile(() => new Function(`class __cockpitScript { static {\n${code}\n} }`)).fn) {
      run = () => (0, eval)(code);
    } else {
      const asBody = compile(() => new AF(code));
      if (!asBody.fn) return { ok: false, error: message(asBody.error) };
      run = asBody.fn;
    }
  } catch (e) {
    return { ok: false, csp: true, error: message(e) };
  }
  try {
    // `await` settles any thenable and passes every other value through; an
    // `instanceof Promise` test would miss cross-realm Promises and thenables.
    return { ok: true, data: await run() };
  } catch (e) {
    return { ok: false, error: message(e) };
  }
}

/**
 * The CSP fallback: evaluate over CDP, which page CSP does not bind.
 * `send(method, params)` issues one CDP command against the target.
 *
 * replMode settles top-level `await`, but a value that IS a Promise comes back
 * unsettled (DevTools prints it as `Promise {<fulfilled>}` for the same
 * reason). So the value is kept as a remote object and settled in a second step.
 *
 * Runs the code once and never retries: replMode rejects a top-level `return`
 * (only the MAIN-world path accepts one), and nothing short of running the
 * code tells that SyntaxError apart from one the code throws while running.
 */
export async function cdpEvaluateVia(send, expression, contextId) {
  // Per call: calls on one page overlap, and releasing a shared group would
  // free another call's object before its second step reads it.
  const objectGroup = `cockpit-evaluate-${crypto.randomUUID()}`;
  try {
    const res = await send('Runtime.evaluate', {
      expression,
      contextId,
      awaitPromise: true,
      returnByValue: false,
      objectGroup,
      replMode: true,
      userGesture: true,
    });
    throwIfException(res);
    if (!res.result?.objectId) return res.result?.value; // primitives carry their value
    const settled = await send('Runtime.callFunctionOn', {
      objectId: res.result.objectId,
      functionDeclaration: 'async function () { return await this; }',
      awaitPromise: true,
      returnByValue: true,
    });
    throwIfException(settled);
    return settled.result?.value;
  } finally {
    await Promise.resolve(send('Runtime.releaseObjectGroup', { objectGroup })).catch(() => {});
  }
}

function throwIfException(res) {
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed');
  }
}
