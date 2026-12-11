import { AuthForm } from '../auth-form';
import { supabaseConfigured } from '@/lib/env';

export const metadata = { title: 'Sign in' };
export default function LoginPage() {
  return <AuthForm mode="login" demo={!supabaseConfigured()} />;
}
