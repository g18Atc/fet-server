export const controlKey = (jobId: string) => `fet:job:${jobId}:control`;
export function decodeStopChoice(value: string): 'current' | 'highest' {
  return value === 'stop:current' ? 'current' : 'highest';
}
