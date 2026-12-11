import { PhoneCall, ShieldCheck, Clock, CalendarCheck } from 'lucide-react';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-primary p-12 text-primary-foreground lg:flex lg:flex-col lg:justify-between dark:bg-[#0b2545]">
        <div className="absolute -right-24 -top-24 size-96 rounded-full bg-accent/20 blur-3xl" />
        <div className="absolute -bottom-32 -left-16 size-96 rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex items-center gap-2.5">
          <span className="grid size-10 place-items-center rounded-xl bg-white/10">
            <PhoneCall className="size-5" />
          </span>
          <span className="text-xl font-semibold">
            Estate<span className="text-accent">Line</span>
          </span>
        </div>
        <div className="relative max-w-md space-y-6 text-white">
          <h2 className="text-4xl font-semibold leading-tight tracking-tight">
            The lead you miss is the lead your competitor closes.
          </h2>
          <p className="text-lg text-white/70">
            EstateLine answers every call, qualifies the buyer, and books the showing on your
            calendar — while you&apos;re at the next showing.
          </p>
          <ul className="space-y-3 text-white/85">
            {[
              [Clock, 'Answers in under a second, 24/7'],
              [CalendarCheck, 'Books real showings on your Google Calendar'],
              [ShieldCheck, 'Only speaks from your own listings'],
            ].map(([Icon, text], i) => {
              const I = Icon as typeof Clock;
              return (
                <li key={i} className="flex items-center gap-3">
                  <span className="grid size-8 place-items-center rounded-lg bg-white/10">
                    <I className="size-4 text-accent" />
                  </span>
                  {text as string}
                </li>
              );
            })}
          </ul>
        </div>
        <p className="relative text-sm text-white/50">
          © EstateLine. AI-assisted calls are disclosed to every caller.
        </p>
      </div>
      <div className="flex items-center justify-center p-6">{children}</div>
    </div>
  );
}
