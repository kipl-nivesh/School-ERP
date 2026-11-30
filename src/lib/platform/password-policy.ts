export const PLATFORM_PASSWORD_LENGTH = { min: 8, max: 128 } as const;

export const PLATFORM_PASSWORD_LENGTH_MESSAGE =
  `Use ${PLATFORM_PASSWORD_LENGTH.min} to ${PLATFORM_PASSWORD_LENGTH.max} characters.`;

export function hasPlatformPasswordLength(password: string): boolean {
  return password.length >= PLATFORM_PASSWORD_LENGTH.min && password.length <= PLATFORM_PASSWORD_LENGTH.max;
}
