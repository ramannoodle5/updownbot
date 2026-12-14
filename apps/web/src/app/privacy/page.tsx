import type { Metadata } from 'next';
import { LegalPage } from '../../components/LegalPage';

export const metadata: Metadata = { title: 'Privacy' };

// draft. Have a lawyer review before charging
export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy" updated="13 December 2026">
      <section>
        <h2>What we collect</h2>
        <ul>
          <li><strong>Account:</strong> your email address, or your Google sign-in identity if you use Google.</li>
          <li><strong>Plan:</strong> whether you have an active Pro subscription, and until when.</li>
          <li><strong>Billing:</strong> handled by our payment provider (Stripe). We store a customer reference, never your card number.</li>
          <li><strong>Alerts:</strong> if you turn on push notifications, the browser subscription needed to deliver them.</li>
          <li><strong>Basic logs:</strong> technical logs needed to run and secure the service.</li>
        </ul>
      </section>
      <section>
        <h2>What we use it for</h2>
        <p>To sign you in, give you the right plan, send the alerts you asked for, take payment and keep the service secure. We don’t sell your data and we don’t run third-party ad trackers.</p>
      </section>
      <section>
        <h2>Who processes it</h2>
        <p>Our hosting and database providers, Supabase (sign-in) and Stripe (payments) process data for us under their own terms.</p>
      </section>
      <section>
        <h2>Your choices</h2>
        <ul>
          <li>Turn off push alerts at any time in your browser.</li>
          <li>Cancel your plan from your account.</li>
          <li>Ask us to export or delete your account data. Published callouts are not personal data and stay on the public record.</li>
        </ul>
      </section>
      <section>
        <h2>Changes</h2>
        <p>We will update this page if anything changes; the date above shows the latest version.</p>
      </section>
    </LegalPage>
  );
}
