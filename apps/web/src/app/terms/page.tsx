import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage } from '../../components/LegalPage';

export const metadata: Metadata = { title: 'Terms of use' };

// draft. Have a lawyer review before charging
export default function TermsPage() {
  return (
    <LegalPage title="Terms of use" updated="13 December 2026">
      <section>
        <h2>1. What DexUp is</h2>
        <p>
          DexUp publishes information: graded UP/DOWN callouts about Polymarket’s Bitcoin 5-minute and 15-minute
          markets, and a public record of how those callouts turned out. DexUp does not place trades, hold your money,
          or act for you on Polymarket or anywhere else.
        </p>
        <p>
          DexUp is independent and is not affiliated with, endorsed by or sponsored by Polymarket. “Polymarket” is
          used only to say which markets the callouts are about.
        </p>
      </section>
      <section>
        <h2>2. Information only, not advice</h2>
        <p>
          Callouts are general information, not financial, investment, legal or tax advice, and not a recommendation
          that suits your situation. You decide what to do and you are responsible for the result. See the{' '}
          <Link href="/disclaimer" className="text-accent-bright hover:underline">risk disclaimer</Link>.
        </p>
      </section>
      <section>
        <h2>3. No guarantee</h2>
        <ul>
          <li>Callouts can be wrong. Grades describe past win rates, not promises about the next call.</li>
          <li>Past results, including those on our track record, don’t guarantee future results.</li>
          <li>The service may be late, paused or unavailable, for example when market data is delayed.</li>
        </ul>
      </section>
      <section>
        <h2>4. Your local law and Polymarket’s availability</h2>
        <p>
          Prediction markets are restricted or illegal in some countries and states. Polymarket decides where it is
          available, and that can change. It is your responsibility to check that using Polymarket, and acting on a
          callout, is legal where you live. Don’t use DexUp to get around any restriction.
        </p>
      </section>
      <section>
        <h2>5. Accounts and plans</h2>
        <ul>
          <li>You need to be at least 18 (or the age of majority where you live) to use DexUp.</li>
          <li>DexUp is a paid subscription. Live callouts are for active Pro subscribers. The settled track record is public.</li>
          <li>Pro renews automatically each month or year until you cancel from your account. Cancelling stops the next renewal; access continues until the end of the period you paid for.</li>
          <li>Prices are shown at checkout and may change for future periods with notice.</li>
        </ul>
      </section>
      <section>
        <h2>6. Fair use</h2>
        <p>
          Please don’t resell or republish live callouts, scrape the service, or share your account. Share images and
          links to settled calls are made to be shared.
        </p>
      </section>
      <section>
        <h2>7. Liability</h2>
        <p>
          To the extent the law allows, DexUp is not liable for trading losses or for indirect losses arising from use
          of the service. Nothing in these terms limits rights you have under consumer law that cannot be limited.
        </p>
      </section>
      <section>
        <h2>8. Changes and contact</h2>
        <p>We may update these terms; the date above shows the latest version. Questions: contact us through the site.</p>
      </section>
    </LegalPage>
  );
}
