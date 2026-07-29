import type { TFunction } from 'i18next';
import {
    ClassSociety,
    SurveyStatus,
    SurveyType,
    type SurveyFinding,
} from '../services/api/surveys';

export type FindingSeverity = SurveyFinding['severity'];
export type FindingStatus = SurveyFinding['status'];

interface LabelDefinition<T extends string> {
    value: T;
    labelKey: string;
}

interface StatusLabelDefinition<T extends string> extends LabelDefinition<T> {
    colorClass: string;
}

export const SURVEY_TYPE_DEFINITIONS = [
    { value: SurveyType.ANNUAL, labelKey: 'surveys.types.ANNUAL' },
    { value: SurveyType.INTERMEDIATE, labelKey: 'surveys.types.INTERMEDIATE' },
    { value: SurveyType.SPECIAL, labelKey: 'surveys.types.SPECIAL' },
    { value: SurveyType.TAIL_SHAFT, labelKey: 'surveys.types.TAIL_SHAFT' },
    { value: SurveyType.BOILER, labelKey: 'surveys.types.BOILER' },
    { value: SurveyType.SAFETY_EQUIPMENT, labelKey: 'surveys.types.SAFETY_EQUIPMENT' },
    { value: SurveyType.SAFETY_RADIO, labelKey: 'surveys.types.SAFETY_RADIO' },
    { value: SurveyType.SAFETY_CONSTRUCTION, labelKey: 'surveys.types.SAFETY_CONSTRUCTION' },
    { value: SurveyType.LOAD_LINE, labelKey: 'surveys.types.LOAD_LINE' },
    { value: SurveyType.IOPP, labelKey: 'surveys.types.IOPP' },
    { value: SurveyType.ISPP, labelKey: 'surveys.types.ISPP' },
    { value: SurveyType.IAPP, labelKey: 'surveys.types.IAPP' },
    { value: SurveyType.CAS, labelKey: 'surveys.types.CAS' },
    { value: SurveyType.CONTINUOUS, labelKey: 'surveys.types.CONTINUOUS' },
    { value: SurveyType.BOTTOM, labelKey: 'surveys.types.BOTTOM' },
    { value: SurveyType.OTHER, labelKey: 'surveys.types.OTHER' },
] as const satisfies readonly LabelDefinition<SurveyType>[];

export const CLASS_SOCIETY_DEFINITIONS = [
    { value: ClassSociety.DNV, labelKey: 'surveys.classSocieties.DNV' },
    { value: ClassSociety.LLOYDS_REGISTER, labelKey: 'surveys.classSocieties.LLOYDS_REGISTER' },
    { value: ClassSociety.BUREAU_VERITAS, labelKey: 'surveys.classSocieties.BUREAU_VERITAS' },
    { value: ClassSociety.ABS, labelKey: 'surveys.classSocieties.ABS' },
    { value: ClassSociety.NIPPON_KAIJI, labelKey: 'surveys.classSocieties.NIPPON_KAIJI' },
    { value: ClassSociety.CCS, labelKey: 'surveys.classSocieties.CCS' },
    { value: ClassSociety.RINA, labelKey: 'surveys.classSocieties.RINA' },
    { value: ClassSociety.KOREAN_REGISTER, labelKey: 'surveys.classSocieties.KOREAN_REGISTER' },
    { value: ClassSociety.INDIAN_REGISTER, labelKey: 'surveys.classSocieties.INDIAN_REGISTER' },
    { value: ClassSociety.TURKISH_LLOYD, labelKey: 'surveys.classSocieties.TURKISH_LLOYD' },
    { value: ClassSociety.OTHER, labelKey: 'surveys.classSocieties.OTHER' },
] as const satisfies readonly LabelDefinition<ClassSociety>[];

export const SURVEY_STATUS_DEFINITIONS = [
    {
        value: SurveyStatus.SCHEDULED,
        labelKey: 'surveys.statuses.SCHEDULED',
        colorClass: 'bg-n-accent/10 text-n-accent border-n-accent/20',
    },
    {
        value: SurveyStatus.DUE_SOON,
        labelKey: 'surveys.statuses.DUE_SOON',
        colorClass: 'bg-n-warn/10 text-n-warn border-n-warn/20',
    },
    {
        value: SurveyStatus.OVERDUE,
        labelKey: 'surveys.statuses.OVERDUE',
        colorClass: 'bg-n-crit/10 text-n-crit border-n-crit/20',
    },
    {
        value: SurveyStatus.IN_PROGRESS,
        labelKey: 'surveys.statuses.IN_PROGRESS',
        colorClass: 'bg-n-accent/10 text-n-accent border-n-accent/20',
    },
    {
        value: SurveyStatus.COMPLETED,
        labelKey: 'surveys.statuses.COMPLETED',
        colorClass: 'bg-n-ok/10 text-n-ok border-n-ok/20',
    },
    {
        value: SurveyStatus.POSTPONED,
        labelKey: 'surveys.statuses.POSTPONED',
        colorClass: 'bg-n-muted/10 text-n-muted border-n-muted/20',
    },
] as const satisfies readonly StatusLabelDefinition<SurveyStatus>[];

export const FINDING_SEVERITY_DEFINITIONS = [
    {
        value: 'minor',
        labelKey: 'surveys.findingSeverities.minor',
        colorClass: 'bg-n-warn/10 text-n-warn border-n-warn/20',
    },
    {
        value: 'major',
        labelKey: 'surveys.findingSeverities.major',
        colorClass: 'bg-n-warn/15 text-n-warn border-n-warn/30',
    },
    {
        value: 'critical',
        labelKey: 'surveys.findingSeverities.critical',
        colorClass: 'bg-n-crit/10 text-n-crit border-n-crit/20',
    },
] as const satisfies readonly StatusLabelDefinition<FindingSeverity>[];

export const FINDING_STATUS_DEFINITIONS = [
    {
        value: 'open',
        labelKey: 'surveys.findingStatuses.open',
        colorClass: 'bg-n-crit/10 text-n-crit',
    },
    {
        value: 'in_progress',
        labelKey: 'surveys.findingStatuses.in_progress',
        colorClass: 'bg-n-accent/10 text-n-accent',
    },
    {
        value: 'resolved',
        labelKey: 'surveys.findingStatuses.resolved',
        colorClass: 'bg-n-ok/10 text-n-ok',
    },
] as const satisfies readonly StatusLabelDefinition<FindingStatus>[];

function resolveDefinition<T extends string>(
    value: unknown,
    definitions: readonly LabelDefinition<T>[],
): LabelDefinition<T> | undefined {
    return typeof value === 'string'
        ? definitions.find((definition) => definition.value === value)
        : undefined;
}

function resolveStatusDefinition<T extends string>(
    value: unknown,
    definitions: readonly StatusLabelDefinition<T>[],
): StatusLabelDefinition<T> | undefined {
    return typeof value === 'string'
        ? definitions.find((definition) => definition.value === value)
        : undefined;
}

function labelFor<T extends string>(
    value: unknown,
    definitions: readonly LabelDefinition<T>[],
    unknownKey: string,
    t: TFunction,
): string {
    const definition = resolveDefinition(value, definitions);
    return t(definition?.labelKey ?? unknownKey);
}

export function resolveSurveyTypeLabel(value: unknown, t: TFunction): string {
    return labelFor(value, SURVEY_TYPE_DEFINITIONS, 'surveys.unknownType', t);
}

export function resolveClassSocietyLabel(value: unknown, t: TFunction): string {
    return labelFor(value, CLASS_SOCIETY_DEFINITIONS, 'surveys.unknownClassSociety', t);
}

export function resolveSurveyStatusLabel(value: unknown, t: TFunction): string {
    return labelFor(value, SURVEY_STATUS_DEFINITIONS, 'surveys.unknownStatus', t);
}

export function resolveFindingSeverityLabel(value: unknown, t: TFunction): string {
    return labelFor(value, FINDING_SEVERITY_DEFINITIONS, 'surveys.unknownFindingSeverity', t);
}

export function resolveFindingStatusLabel(value: unknown, t: TFunction): string {
    return labelFor(value, FINDING_STATUS_DEFINITIONS, 'surveys.unknownFindingStatus', t);
}

export function surveyStatusColorClass(value: unknown): string {
    return resolveStatusDefinition(value, SURVEY_STATUS_DEFINITIONS)?.colorClass
        ?? 'bg-n-muted/10 text-n-muted border-n-muted/20';
}

export function findingSeverityColorClass(value: unknown): string {
    return resolveStatusDefinition(value, FINDING_SEVERITY_DEFINITIONS)?.colorClass
        ?? 'bg-n-muted/10 text-n-muted border-n-muted/20';
}

export function findingStatusColorClass(value: unknown): string {
    return resolveStatusDefinition(value, FINDING_STATUS_DEFINITIONS)?.colorClass
        ?? 'bg-n-muted/10 text-n-muted';
}
