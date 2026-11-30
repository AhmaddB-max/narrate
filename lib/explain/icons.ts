import { AlignLeftIcon, BabyIcon, BookOpenTextIcon, GraduationCapIcon, LandmarkIcon, LightbulbIcon, MessageCircleQuestionIcon, type LucideIcon } from "lucide-react";
import type { ExplanationStyleId } from "./styles";

export const STYLE_ICONS: Record<ExplanationStyleId, LucideIcon> = {
  feynman: LightbulbIcon,
  caesar: LandmarkIcon,
  socratic: MessageCircleQuestionIcon,
  academic: GraduationCapIcon,
  eli5: BabyIcon,
  story: BookOpenTextIcon,
  summary: AlignLeftIcon,
};
