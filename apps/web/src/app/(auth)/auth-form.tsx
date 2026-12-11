'use client';
import Link from 'next/link';
import { useActionState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { loginAction, signupAction } from '../actions';

export function AuthForm({ mode, demo }: { mode: 'login' | 'signup'; demo: boolean }) {
  const [state, action, pending] = useActionState(
    mode === 'login' ? loginAction : signupAction,
    null,
  );
  return (
    <div className="w-full max-w-sm">
      <h1 className="text-2xl font-semibold tracking-tight">
        {mode === 'login' ? 'Welcome back' : 'Create your account'}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {mode === 'login'
          ? 'Sign in to see who called while you were out.'
          : 'Set up your AI receptionist in about 10 minutes.'}
      </p>
      {demo && (
        <p className="mt-4 rounded-lg border border-dashed border-accent/50 bg-accent-soft/50 p-3 text-xs text-muted-foreground">
          <b className="text-accent">Demo mode:</b> Supabase isn&apos;t configured, so any details
          will sign you in to the sample workspace.
        </p>
      )}
      <form action={action} className="mt-6 space-y-4">
        {mode === 'signup' && (
          <Field label="Full name">
            <Input
              name="full_name"
              autoComplete="name"
              required={!demo}
              placeholder="Jordan Ellis"
            />
          </Field>
        )}
        <Field label="Email">
          <Input
            name="email"
            type="email"
            autoComplete="email"
            required={!demo}
            placeholder="you@brokerage.com"
          />
        </Field>
        <Field label="Password">
          <Input
            name="password"
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required={!demo}
            minLength={mode === 'signup' ? 8 : 6}
          />
        </Field>
        {state && !state.ok && (
          <p
            role="alert"
            className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {state.error}
          </p>
        )}
        <Button type="submit" className="w-full" size="lg" disabled={pending}>
          {pending && <Loader2 className="animate-spin" />}
          {mode === 'login' ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        {mode === 'login' ? (
          <>
            New here?{' '}
            <Link href="/signup" className="font-medium text-accent hover:underline">
              Create an account
            </Link>
          </>
        ) : (
          <>
            Already have an account?{' '}
            <Link href="/login" className="font-medium text-accent hover:underline">
              Sign in
            </Link>
          </>
        )}
      </p>
    </div>
  );
}
