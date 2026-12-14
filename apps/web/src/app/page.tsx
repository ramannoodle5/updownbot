import { Card } from '../components/ui/Card';
import { Countdown } from '../components/ui/Countdown';
import { DirectionPill } from '../components/ui/DirectionPill';
import { Disclaimer } from '../components/ui/Disclaimer';
import { GradeBadge } from '../components/ui/GradeBadge';
import { Stat } from '../components/ui/Stat';

// Placeholder home; the landing page replaces it (Task 23).
export default function Home() {
  return (
    <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8">
      <h1 className="text-gradient text-4xl font-bold tracking-tight sm:text-6xl">DexUp</h1>
      <Card glow className="mt-10 max-w-sm p-6">
        <div className="flex items-center justify-between">
          <DirectionPill dir="UP" size="lg" />
          <GradeBadge grade="A+" size="lg" />
        </div>
        <div className="mt-6 grid grid-cols-2 gap-6">
          <Stat label="Win chance" value="72%" />
          <Stat label="Closes in" value={<Countdown toSec={0} />} />
        </div>
        <div className="mt-6 flex gap-2">
          <GradeBadge grade="A" />
          <GradeBadge grade="B" />
          <DirectionPill dir="DOWN" />
        </div>
      </Card>
      <Disclaimer className="mt-10" />
    </div>
  );
}
