import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage } from '../../components/LegalPage';
import { DISCLAIMER_TEXT } from '../../components/ui/Disclaimer';

export const metadata: Metadata = { title: 'Risk disclaimer' };

// draft. Have a lawyer review before charging
export default function DisclaimerPage() {
  return (
    <LegalPage title="Risk disclaimer" updated="13 December 2026">
      <p className="rounded-xl border border-accent/40 bg-accent/10 p-4 text-base font-medium text-text">{DISCLAIMER_TEXT}</p>
      <section>
        <h2>You can lose the money you put in</h2>
        <p>
          On Polymarket, the side that loses pays nothing. If you buy shares on a call that turns out wrong, you lose
          what you paid for them. Only use money you can afford to lose.
        </p>
      </section>
      <section>
        <h2>Calls are estimates</h2>
        <p>
          A win chance of 70% means roughly 3 in 10 such calls lose. Even a grade that does well over hundreds of calls
          can have long losing streaks. Results on the track record are measured, not promised.
        </p>
      </section>
      <section>
        <h2>How results are counted</h2>
        <p>
          Every published call is recorded and settled on Polymarket’s own result. Profit and loss assume a $100 buy
          at the average price available 10 seconds after the call. Your own price may be
          better or worse. Each day’s record is fingerprinted and published so it can’t be quietly changed. See the{' '}
          <Link href="/results" className="text-accent-bright hover:underline">track record</Link>.
        </p>
      </section>
      <section>
        <h2>Not advice, and check your local law</h2>
        <p>
          DexUp is information only. It is not financial advice and doesn’t know your situation. Prediction markets are
          not legal everywhere, and Polymarket isn’t available in every country. Checking that is up to you.
        </p>
      </section>
    </LegalPage>
  );
}
