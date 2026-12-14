export interface PasswordRequirement {
  label: string
  test: (password: string) => boolean
}

export const PASSWORD_REQUIREMENTS: readonly PasswordRequirement[] = [
  { label: 'At least 8 characters', test: (pw) => pw.length >= 8 },
  { label: 'One uppercase letter', test: (pw) => /[A-Z]/.test(pw) },
  { label: 'One number', test: (pw) => /[0-9]/.test(pw) },
  { label: 'One special character', test: (pw) => /[^A-Za-z0-9]/.test(pw) },
]

export function isPasswordStrong(password: string): boolean {
  return PASSWORD_REQUIREMENTS.every((req) => req.test(password))
}

export function validatePasswordStrength(password: string): string | null {
  if (!isPasswordStrong(password)) {
    return 'Password must be at least 8 characters and include an uppercase letter, a number, and a special character.'
  }
  return null
}
