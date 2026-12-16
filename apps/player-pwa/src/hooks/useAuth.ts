'use client';

import { useMutation } from '@tanstack/react-query';
import { fetcher } from '@/lib/fetcher';
import { useAppStore } from '@/store/useAppStore';
import { z } from 'zod';

// ─── Zod Schemas

interface SendOtpResponse {
  message: string;
  otpExpiresIn: number;
}

interface VerifyOtpResponse {
  isNewUser: boolean;
  /** P2-11 parity (run #49 follow-up): present when the request opted in
   *  with responseToken:true — the only session carrier on prod, where the
   *  cross-site cookie is refused by the browser. */
  token?: string;
}

interface CompleteProfileResponse {
  id: string;
  phone: string;
  full_name: string;
  handle: string;
  avatar_url: string | null;
  preferred_location: string | null;
  preferred_position: string | null;
  role: string;
}

// ─── Zod Schemas ──────────────────────────────────────

export const phoneSchema = z.object({
  phone: z
    .string()
    .min(9, 'Phone number must be at least 9 digits')
    .max(9, 'Phone number must be exactly 9 digits')
    .regex(/^\d+$/, 'Phone number must contain only digits'),
});

export const otpSchema = z.object({
  otp: z
    .string()
    .length(6, 'OTP must be exactly 6 digits')
    .regex(/^\d{6}$/, 'OTP must contain only digits'),
});

export const completeProfileSchema = z.object({
  fullName: z
    .string()
    .min(2, 'Full name must be at least 2 characters')
    .max(50, 'Full name must be under 50 characters'),
  preferredLocation: z.string().min(2, 'Location must be at least 2 characters').max(100).optional().or(z.literal('')),
  preferredPosition: z.string().optional(),
});

export type PhoneInput = z.infer<typeof phoneSchema>;
export type OtpInput = z.infer<typeof otpSchema>;
export type CompleteProfileInput = z.infer<typeof completeProfileSchema>;

// ─── Send OTP ────────────────────────────────────────

export function useSendOtp() {
  return useMutation<
    SendOtpResponse,
    Error,
    { phone: string; turnstileToken?: string | null }
  >({
    // F1 (run #212): turnstileToken rides along ONLY when the login screen
    // armed the widget (health-advertised); undefined = flag-off legacy shape.
    mutationFn: ({ phone, turnstileToken }) =>
      fetcher<SendOtpResponse>('/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({
          phone: `+966${phone}`,
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      }),
  });
}

// ─── Verify OTP ───────────────────────────────────────

export function useVerifyOtp() {
  return useMutation<
    VerifyOtpResponse,
    Error,
    { phone: string; otp: string; termsVersion?: string }
  >({
    mutationFn: ({ phone, otp, termsVersion }) =>
      fetcher<VerifyOtpResponse>('/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          phone: `+966${phone}`,
          code: otp,
          surface: 'player',
          // P2-11 parity: prod (vercel ↔ onrender) can't store the cross-site
          // cookie — opt into the body token like the email channel does.
          responseToken: true,
          // D-20261206-01: consent record — version shown on the login accept
          // line; the API stamps terms_accepted_at + terms_version on success.
          ...(termsVersion ? { termsVersion } : {}),
        }),
      }),
  });
}

// ─── Email + OTP (email-otp-login cycle, run #46) ────────────────

interface EmailSendOtpResponse {
  message: string;
}

interface EmailVerifyOtpResponse {
  isNewUser: boolean;
  /** Present because the email flow sends responseToken:true — the prod
   * API (render) cannot set a working cross-origin cookie for the PWA
   * (vercel); P2-11 documented exception. */
  token?: string;
}

export function useSendEmailOtp() {
  return useMutation<EmailSendOtpResponse, Error, { email: string; turnstileToken?: string | null }>({
    mutationFn: ({ email, turnstileToken }) =>
      fetcher<EmailSendOtpResponse>('/auth/email/send-otp', {
        method: 'POST',
        body: JSON.stringify({
          email,
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      }),
  });
}

export function useVerifyEmailOtp() {
  return useMutation<
    EmailVerifyOtpResponse,
    Error,
    { email: string; otp: string; termsVersion?: string }
  >({
    mutationFn: ({ email, otp, termsVersion }) =>
      fetcher<EmailVerifyOtpResponse>('/auth/email/verify-otp', {
        method: 'POST',
        body: JSON.stringify({
          email,
          code: otp,
          surface: 'player',
          responseToken: true,
          // D-20261206-01: consent record (same contract as the phone flow).
          ...(termsVersion ? { termsVersion } : {}),
        }),
      }),
  });
}

// ─── Complete Profile ─────────────────────────────────

export function useCompleteProfile() {
  const updateUser = useAppStore((s) => s.updateUser);
  const setOnboarded = useAppStore((s) => s.setOnboarded);

  return useMutation<
    CompleteProfileResponse,
    Error,
    CompleteProfileInput
  >({
    mutationFn: (data) =>
      // API key names use snake_case.
      // Cutover Card 2 (2026-11-16): `handle` is deliberately NOT sent — the
      // SERVER derives it from full_name (slugifyHandle) and auto-picks a free
      // one on collision (pickFreeHandle). The old client-side derivation
      // (`name.toLowerCase().replace(/\s+/g,'_')`) collided on common names
      // ("abdullah" was already taken in prod) and silently produced
      // unusable handles for Arabic-script names. The authoritative handle
      // comes back in the response and lands in the store below.
      fetcher<CompleteProfileResponse>('/auth/complete-profile', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: data.fullName,
          preferred_location: data.preferredLocation,
          preferred_position: data.preferredPosition,
        }),
      }),
    onSuccess: (data) => {
      // 2026-09-17: locale now derives from the URL — this hook previously
      // hardcoded 'ar' into the store on every complete-profile save.
      const seg =
        typeof window !== 'undefined'
          ? window.location.pathname.split('/')[1]?.toLowerCase()
          : undefined;
      const locale: 'ar' | 'en' = seg === 'en' ? 'en' : 'ar';
      const profile = {
        id: data.id,
        fullName: data.full_name,
        handle: data.handle,
        avatarUrl: data.avatar_url ?? '',
        phone: data.phone,
        preferredLocation: data.preferred_location ?? '',
        preferredPosition: data.preferred_position ?? '',
        locale,
      };
      // The verify page guarantees login() before this screen mounts, so the
      // updateUser merge is the normal path. If the store user is STILL null
      // (deep-link onto this page with a valid token), updateUser would
      // silently no-op — promote with the FULL response row instead.
      if (useAppStore.getState().user) {
        updateUser(profile);
      } else {
        useAppStore.getState().login(profile, '');
      }
      setOnboarded(true);
    },
  });
}
