// Clerk Protect asks the browser a question before it makes a new account, and
// the answer arrives on the window from the script that Clerk names on the
// sign up. Nothing here is about the person: the door only carries the answer
// back to Clerk, and says so plainly when it does not arrive.

/// The check that Clerk keeps on the sign up while it waits for an answer.
export interface ProtectCheck {
  status?: string;
  token?: string;
  sdkUrl?: string;
}

/// The little object Clerk Protect leaves on the window: a promise that holds
/// the answer, in the shape `{ token }`.
interface Specter {
  ready?: Promise<{ token?: string } | undefined>;
}

/// Wait for a promise, but not for ever: a page in a background tab, or a
/// network that never answers, must not leave the door hanging.
function within<T>(work: Promise<T> | undefined, ms: number): Promise<T | undefined> {
  if (!work) {
    return Promise.resolve(undefined);
  }
  return Promise.race([
    work.catch(() => undefined),
    new Promise<undefined>((done) => {
      window.setTimeout(() => {
        done(undefined);
      }, ms);
    }),
  ]);
}

/// The proof token of a pending check, or `null` when there is none to have.
export async function protectProof(check: ProtectCheck | null | undefined): Promise<string | null> {
  const sdkUrl = check?.sdkUrl;
  if (!sdkUrl) {
    return null;
  }
  const world = window as Window & { __clerk_specter?: Specter };
  if (!world.__clerk_specter) {
    // Clerk usually adds this script itself. This is the fallback for the page
    // where it did not, so the check still gets its chance to answer.
    await new Promise<void>((done) => {
      const script = document.createElement("script");
      script.type = "module";
      script.src = sdkUrl;
      script.addEventListener("load", () => {
        done();
      });
      script.addEventListener("error", () => {
        done();
      });
      document.head.append(script);
      window.setTimeout(done, 5000);
    });
  }
  const answer = await within(world.__clerk_specter?.ready, 5000);
  return answer?.token ?? null;
}
