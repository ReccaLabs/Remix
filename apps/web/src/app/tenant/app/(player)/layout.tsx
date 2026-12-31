import type { ReactNode } from 'react';
import { StudentGate } from '@/components/portal/student-gate';
import { studentLayoutMetadata } from '@/server/metadata';

/**
 * Lesson pages, without the portal's menu (Lesson Player 4a–4c). Every link out of here is a plain
 * `<a>`: only a full page load leaves the policy that allows the video player (`lessonHref`).
 */

export const generateMetadata = studentLayoutMetadata;

export default function PlayerLayout({ children }: { children: ReactNode }) {
  return <StudentGate>{() => children}</StudentGate>;
}
