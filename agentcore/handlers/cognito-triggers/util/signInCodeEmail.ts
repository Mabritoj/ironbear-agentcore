/**
 * The branded sign-in code email. Pure: Cognito substitutes the real code for
 * `codePlaceholder` (its `{####}` codeParameter) when it sends the message.
 *
 * Inline styles and hex colours are deliberate: email clients ignore
 * stylesheets. The colours are the IronBEAR site's light ("paper") tokens, from
 * webapp/website/src/styles/tokens.css in the ironbear repo.
 */
export const SIGN_IN_CODE_SUBJECT = 'Your IronBEAR sign-in code';

export function buildSignInCodeEmail(codePlaceholder: string): string {
  return `
    <div style="background-color:#e8edf0;padding:40px 20px;font-family:'Inter',Arial,sans-serif;">
      <div style="max-width:420px;margin:0 auto;background-color:#f8fafb;border-radius:18px;padding:40px 32px;text-align:center;">
        <div style="margin:0 0 24px;font-family:'Space Grotesk',Arial,sans-serif;font-size:22px;font-weight:700;color:#0a0e12;">Iron<span style="color:#0b63c4;">BEAR</span></div>
        <h1 style="margin:0 0 8px;font-size:20px;color:#0a0e12;">Your sign-in code</h1>
        <p style="margin:0 0 28px;font-size:14px;color:#273540;">Enter this code to finish signing in to IronBEAR.</p>
        <div style="display:inline-block;padding:16px 24px;background-color:#e8edf0;border-radius:12px;font-size:28px;font-weight:700;letter-spacing:6px;color:#0b63c4;">${codePlaceholder}</div>
        <p style="margin:28px 0 0;font-size:12px;color:#56636e;">This code expires shortly. If you didn't request this, you can safely ignore this email.</p>
      </div>
    </div>
  `.trim();
}
