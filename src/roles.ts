export const roles = ['customer','restaurant','rider','admin'] as const
export type Role = typeof roles[number]
export function allowed(role: Role, accepted: readonly Role[]) {
  return accepted.includes(role)
}
