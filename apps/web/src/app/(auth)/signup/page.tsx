import { AuthForm } from '../auth-form';
import { supabaseConfigured } from '@/lib/env';

export const metadata = { title: 'Create account' };
export default function SignupPage() {
  return <AuthForm mode="signup" demo={!supabaseConfigured()} />;
}
