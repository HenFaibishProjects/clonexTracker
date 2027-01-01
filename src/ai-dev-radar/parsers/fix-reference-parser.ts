const FIX_WORD = /\bfix(?:e[sd])?\b/i;
const ISSUE_REFERENCE = /(?:([\w.-]+\/[\w.-]+))?#(\d{1,9})\b|github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d{1,9})\b/g;

export function findFixedIssueNumbers(notes: string, repository: string): number[] {
  const numbers = new Set<number>();
  for (const line of notes.split('\n').filter((candidate) => FIX_WORD.test(candidate))) {
    for (const match of line.matchAll(ISSUE_REFERENCE)) {
      const referencedRepository = match[1] ?? match[3] ?? repository;
      if (referencedRepository.toLowerCase() === repository.toLowerCase()) numbers.add(Number(match[2] ?? match[4]));
    }
  }
  return [...numbers];
}
