import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
    lstat,
    mkdir,
    open,
    realpath,
    rename,
    rm,
} from 'node:fs/promises';
import path from 'node:path';

export const MANUAL_CORPUS_RETRIEVED_AT = '2026-07-29';
export const MANUAL_CORPUS_RIGHTS_NOTE = [
    'Each manual is publicly retrievable from its manufacturer.',
    'The files are used only as transient quality-test inputs.',
    'Neryth does not redistribute the PDFs.',
].join(' ');

const MAX_MANUAL_BYTES = 10 * 1024 * 1024;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_REDIRECTS = 3;

export type ManualCorpusId =
    | 'alfa-mab-206s'
    | 'danfoss-vlt-hvac'
    | 'kongsberg-pi50'
    | 'kongsberg-ea600'
    | 'cummins-onan-mdkbh';

export interface ManualCorpusEntry {
    id: ManualCorpusId;
    title: string;
    officialUrl: string;
    approvedHost: string;
    sha256: string;
    bytes: number;
    pages: number;
    extractedWords: number;
    /** Immutable observation from production's page-aware PDF renderer. */
    pageAwareExtractedWords: number;
    /** Bounded allowance for renderer text-item boundary drift. */
    wordCountToleranceRatio: number;
    criticalPages: readonly {
        page: number;
        minimumWords: number;
    }[];
    emptyPhysicalPages: number;
    retrievedAt: typeof MANUAL_CORPUS_RETRIEVED_AT;
}

export interface PhysicalPageRange {
    start: number;
    end: number;
}

export interface RequiredFactGroup {
    id: string;
    /** A group passes when every fragment in at least one alternative is present. */
    anyOf: readonly (readonly string[])[];
}

export type EvaluationQuestionKind = 'answerable' | 'abstention' | 'facility-isolation';

export interface ManualEvaluationQuestion {
    id: string;
    prompt: string;
    kind: EvaluationQuestionKind;
    expectedSourceIds: readonly ManualCorpusId[];
    requiredEvidencePagesByFact: Readonly<
        Record<string, readonly PhysicalPageRange[]>
    >;
    acceptableCitationPagesByFact: Readonly<
        Record<string, readonly PhysicalPageRange[]>
    >;
    factGroups: readonly RequiredFactGroup[];
    forbiddenContradictions: readonly string[];
    crossDocument?: boolean;
}

export const MANUAL_CORPUS: readonly ManualCorpusEntry[] = [
    {
        id: 'alfa-mab-206s',
        title: 'Alfa Laval Separator Manual MAB 206S-24',
        officialUrl: 'https://assets.alfalaval.com/documents/pcd2c2568/alfa-laval-separator-manual-mab-206s-24-spec-8812402215-rev3.pdf',
        approvedHost: 'assets.alfalaval.com',
        sha256: '17c5e1333793492a2b695bf3b76fc2af42c07a25bcaa6aff5d6946c9b2fd3aec',
        bytes: 5_968_302,
        pages: 190,
        extractedWords: 24_238,
        pageAwareExtractedWords: 24_595,
        wordCountToleranceRatio: 0.02,
        criticalPages: [
            { page: 10, minimumWords: 120 },
            { page: 53, minimumWords: 120 },
            { page: 54, minimumWords: 87 },
            { page: 57, minimumWords: 111 },
        ],
        emptyPhysicalPages: 0,
        retrievedAt: MANUAL_CORPUS_RETRIEVED_AT,
    },
    {
        id: 'danfoss-vlt-hvac',
        title: 'Danfoss VLT HVAC Drive Operating Guide',
        officialUrl: 'https://assets.danfoss.com/documents/276813/AU430028034214en-US0701.pdf',
        approvedHost: 'assets.danfoss.com',
        sha256: '2383f498b084056af407a1ef8e5e63a18d5d8ac7b4c005834166f2b55e5a0a5a',
        bytes: 5_949_362,
        pages: 338,
        extractedWords: 113_227,
        pageAwareExtractedWords: 126_681,
        wordCountToleranceRatio: 0.02,
        criticalPages: [
            { page: 45, minimumWords: 369 },
            { page: 46, minimumWords: 304 },
            { page: 177, minimumWords: 354 },
            { page: 289, minimumWords: 754 },
        ],
        emptyPhysicalPages: 0,
        retrievedAt: MANUAL_CORPUS_RETRIEVED_AT,
    },
    {
        id: 'kongsberg-pi50',
        title: 'Kongsberg Simrad PI50 Operator Manual',
        officialUrl: 'https://www.kongsberg.com/contentassets/de111239215b463f9424bb648a5e0398/328457ac_pi50_operator_manual_english.pdf',
        approvedHost: 'www.kongsberg.com',
        sha256: 'c3f008b380791c7140bd9ea97f116362fe028d40e11b5f30a44a8842fbf0a7a5',
        bytes: 10_453_374,
        pages: 148,
        extractedWords: 38_082,
        pageAwareExtractedWords: 49_660,
        wordCountToleranceRatio: 0.02,
        criticalPages: [
            { page: 32, minimumWords: 178 },
            { page: 33, minimumWords: 270 },
            { page: 60, minimumWords: 255 },
        ],
        emptyPhysicalPages: 1,
        retrievedAt: MANUAL_CORPUS_RETRIEVED_AT,
    },
    {
        id: 'kongsberg-ea600',
        title: 'Kongsberg Simrad EA600 Operator Manual',
        officialUrl: 'https://www.kongsberg.com/globalassets/kongsberg/1.-what-we-do/2.-ocean-space/3.-ocean-science/ea-single-beams/old-documents-media/164354_ea600_operator_manual.pdf',
        approvedHost: 'www.kongsberg.com',
        sha256: '6d13312471c9ce8d68f56d5b3293f298e80d888047750e958f20d36c7150743d',
        bytes: 2_577_634,
        pages: 253,
        extractedWords: 49_796,
        pageAwareExtractedWords: 40_316,
        wordCountToleranceRatio: 0.02,
        criticalPages: [
            { page: 23, minimumWords: 198 },
            { page: 28, minimumWords: 184 },
            { page: 60, minimumWords: 181 },
            { page: 61, minimumWords: 246 },
            { page: 120, minimumWords: 303 },
        ],
        emptyPhysicalPages: 4,
        retrievedAt: MANUAL_CORPUS_RETRIEVED_AT,
    },
    {
        id: 'cummins-onan-mdkbh',
        title: 'Cummins Onan MDKBH Operator Manual',
        officialUrl: 'https://www.cummins.com/sites/default/files/2024-07/cummins-onan-manual-mdkbh.pdf',
        approvedHost: 'www.cummins.com',
        sha256: '95add8f47fb54e957de11c7793b2c18a47a6f4a6601cc83b86daa7317bbb93f5',
        bytes: 7_641_653,
        pages: 82,
        extractedWords: 20_380,
        pageAwareExtractedWords: 20_435,
        wordCountToleranceRatio: 0.02,
        criticalPages: [
            { page: 8, minimumWords: 186 },
            { page: 32, minimumWords: 146 },
            { page: 33, minimumWords: 134 },
            { page: 36, minimumWords: 326 },
            { page: 41, minimumWords: 188 },
        ],
        emptyPhysicalPages: 2,
        retrievedAt: MANUAL_CORPUS_RETRIEVED_AT,
    },
] as const;

const facts = (
    ...groups: Array<[string, ...Array<string | readonly string[]>]>
): RequiredFactGroup[] => groups.map(([id, ...alternatives]) => ({
    id,
    anyOf: alternatives.map(value => typeof value === 'string' ? [value] : value),
}));

interface ManualEvaluationQuestionDefinition
    extends Omit<
        ManualEvaluationQuestion,
        'requiredEvidencePagesByFact' | 'acceptableCitationPagesByFact'
    > {
    /**
     * Authoring shorthand only. The exported contract is expanded into an
     * immutable page allowlist for every individual fact.
     */
    defaultEvidencePages: readonly PhysicalPageRange[];
    evidencePageOverrides?: Readonly<
        Record<string, readonly PhysicalPageRange[]>
    >;
    citationPageOverrides?: Readonly<
        Record<string, readonly PhysicalPageRange[]>
    >;
}

const physicalPages = (...pages: number[]): PhysicalPageRange[] =>
    pages.map(page => ({ start: page, end: page }));

const MANUAL_EVALUATION_QUESTION_DEFINITIONS:
readonly ManualEvaluationQuestionDefinition[] = [
    {
        id: 'alfa-service-intervals',
        prompt: 'For the Alfa Laval MAB 206S-24, what are the intermediate and major service intervals?',
        kind: 'answerable',
        expectedSourceIds: ['alfa-mab-206s'],
        defaultEvidencePages: physicalPages(53),
        factGroups: facts(
            ['intermediate-months', '3 months'],
            ['intermediate-hours', '2000 operating hours', '2 000 operating hours'],
            ['major-months', '12 months'],
            ['major-hours', '8000 operating hours', '8 000 operating hours'],
        ),
        forbiddenContradictions: ['intermediate service every 12 months', 'major service every 3 months'],
    },
    {
        id: 'alfa-major-procedure-boundary',
        prompt: 'At major service for the Alfa Laval MAB 206S-24, state the interval and the first two procedure actions.',
        kind: 'answerable',
        expectedSourceIds: ['alfa-mab-206s'],
        defaultEvidencePages: physicalPages(53, 54),
        factGroups: facts(
            ['major-interval', ['12 months', '8000 operating hours'], ['12 months', '8 000 operating hours']],
            ['dismantle-place', ['dismantle', 'clean soft surface'], ['dismantle', 'clean soft surfaces']],
            ['inspect-clean', ['inspect', 'clean']],
        ),
        forbiddenContradictions: [
            'assemble the parts before inspection',
            'typically every 3 years',
        ],
    },
    {
        id: 'alfa-oil-change',
        prompt: 'Summarize all MAB 206S-24 lubricating-oil change intervals, including Group D, short-period operation, and a new or replaced gear.',
        kind: 'answerable',
        expectedSourceIds: ['alfa-mab-206s'],
        defaultEvidencePages: physicalPages(52, 57),
        evidencePageOverrides: {
            'normal-oil': physicalPages(52, 57),
            'group-d': physicalPages(52, 57),
            'short-operation': physicalPages(57, 173),
            'new-gear': physicalPages(57, 173),
        },
        factGroups: facts(
            ['normal-oil', ['1500 hours', 'normal']],
            ['group-d', ['group d', '2000 hours'], ['group d', '2 000 hours']],
            ['short-operation', ['short', '12 months']],
            ['new-gear',
                ['new', 'gear', '200 operating hours'],
                ['replaced', 'gear', '200 operating hours'],
                ['new', 'gear', '200 hours'],
                ['changing', 'gear', '200 hours'],
            ],
        ),
        forbiddenContradictions: ['first oil change at 1500 operating hours'],
    },
    {
        id: 'alfa-vibration-safety',
        prompt: 'What must the operator do if the MAB 206S-24 develops excessive vibration during rundown?',
        kind: 'answerable',
        expectedSourceIds: ['alfa-mab-206s'],
        defaultEvidencePages: physicalPages(10, 37, 90, 150, 180),
        factGroups: facts(
            ['stop-separator', ['stop', 'separator']],
            ['filled-bowl', ['bowl', 'filled', 'rundown'], ['keep', 'bowl', 'full', 'rundown']],
        ),
        forbiddenContradictions: ['continue operating the separator'],
    },
    {
        id: 'danfoss-ama-procedure',
        prompt: 'For a Danfoss VLT HVAC Drive, describe the complete/reduced AMA procedure and when each AMA variant is used.',
        kind: 'answerable',
        expectedSourceIds: ['danfoss-vlt-hvac'],
        defaultEvidencePages: physicalPages(45, 46),
        factGroups: facts(
            ['select-ama', ['complete ama', 'reduced ama'], ['full ama', 'reduced ama']],
            ['hand-on', 'hand on'],
            ['finish-ok', ['finished', 'ok'], ['complete', 'ok'], ['finish', 'ok']],
            ['cold-stationary',
                ['cold', 'stationary', 'motor'],
                ['cold', 'motor', 'not running'],
            ],
            ['filter-rule',
                ['full ama', 'without', 'filter'],
                ['complete ama', 'without', 'filter'],
                ['full ama', 'remove', 'filter'],
                ['full ama', 'no', 'filter'],
            ],
            ['reduced-filter',
                ['reduced ama', 'with', 'filter'],
                ['reduced ama', 'keep', 'filter'],
                ['reduced ama', 'filter', 'remain'],
            ],
        ),
        forbiddenContradictions: ['full ama with a filter', 'run ama while the motor is rotating'],
    },
    {
        id: 'danfoss-thermal-cutout',
        prompt: 'At what motor thermal readout percentage does the Danfoss VLT HVAC Drive cut out?',
        kind: 'answerable',
        expectedSourceIds: ['danfoss-vlt-hvac'],
        defaultEvidencePages: physicalPages(177),
        factGroups: facts(['cutout-limit', ['100%', 'cut-out'], ['100 percent', 'cut out']]),
        forbiddenContradictions: ['cut-out limit is 90%', 'cut out limit is 90 percent'],
    },
    {
        id: 'danfoss-alarm-14',
        prompt: 'What does Alarm 14 mean on the Danfoss VLT HVAC Drive, and what safety step precedes the checks?',
        kind: 'answerable',
        expectedSourceIds: ['danfoss-vlt-hvac'],
        defaultEvidencePages: physicalPages(289),
        evidencePageOverrides: {
            'alarm-identity': physicalPages(257, 284, 289),
            'earth-fault': physicalPages(289),
            'remove-power': physicalPages(289),
        },
        factGroups: facts(
            ['alarm-identity',
                ['alarm 14', 'earth fault'],
                ['alarm 14', 'ground fault'],
                ['14', 'earth fault'],
                ['14', 'ground fault'],
            ],
            ['earth-fault', ['earth fault', 'drive output', 'motor'], ['ground fault', 'drive output', 'motor']],
            ['remove-power',
                ['remove power', 'check'],
                ['disconnect power', 'check'],
                ['power', 'disconnected', 'checks'],
            ],
        ),
        forbiddenContradictions: ['alarm 14 means overvoltage'],
    },
    {
        id: 'pi50-update-rate',
        prompt: 'How should the Simrad PI50 update rate be configured for PI/PX sensors?',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-pi50'],
        defaultEvidencePages: physicalPages(32, 50),
        factGroups: facts(
            ['sensor-match',
                ['update rate', 'match', 'sensor'],
                ['update rate', 'matches', 'sensor'],
            ],
            ['normal-setting', ['normal', 'pi'], ['normal', 'px']],
        ),
        forbiddenContradictions: ['update rate is independent of the sensor'],
    },
    {
        id: 'pi50-channel-identity',
        prompt: 'State the PI50 communication-channel identity rules, including the spread sensor remote/depth relationship.',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-pi50'],
        defaultEvidencePages: physicalPages(
            53, 54, 57, 59, 61, 63, 65, 67, 69, 70, 72, 75,
        ),
        evidencePageOverrides: {
            'spread-relationship': physicalPages(60, 62),
        },
        factGroups: facts(
            ['channels-match', ['communication channel', 'match']],
            ['channels-unique', ['communication channel', 'unique']],
            ['spread-relationship', ['remote', 'depth', 'spread']],
        ),
        forbiddenContradictions: ['communication channels may be duplicated'],
    },
    {
        id: 'pi50-capacity',
        prompt: 'For the Simrad PI50, what is the receiver-dependent measurement capacity and how many channels does a dual sensor consume?',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-pi50'],
        defaultEvidencePages: physicalPages(
            52, 54, 56, 58, 60, 62, 64, 67, 68, 70, 72, 74,
        ),
        factGroups: facts(
            ['measurement-capacity', ['six', 'ten', 'measurements'], ['6', '10', 'measurements']],
            ['dual-channels', ['dual sensor', 'two communication channels'], ['dual sensor', '2 communication channels']],
        ),
        forbiddenContradictions: ['dual sensor consumes one communication channel'],
    },
    {
        id: 'ea600-questionable-bottom',
        prompt: 'How does the Simrad EA600 report a questionable or unreliable bottom detection?',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-ea600'],
        defaultEvidencePages: physicalPages(23),
        factGroups: facts(
            ['depth-zero', ['0.00', 'depth']],
            ['unreliable', ['no reliable', 'detection'], ['questionable', 'bottom']],
        ),
        forbiddenContradictions: ['0.00 means a confirmed bottom'],
    },
    {
        id: 'ea600-observation-table',
        prompt: 'Compare the expected depth performance of Simrad EA600 transducers 38-7 and 50/200D at 200 kHz.',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-ea600'],
        defaultEvidencePages: physicalPages(28),
        factGroups: facts(
            ['38-7-depth', ['38-7', '3000 meters'], ['38-7', '3000 m']],
            ['50-200d-depth', ['50/200d', '200 khz', '450 meters'], ['50/200d', '200 khz', '450 m']],
            ['unreliable', ['50/200d', 'unreliable', '450']],
        ),
        forbiddenContradictions: ['38-7 is limited to 450 meters'],
    },
    {
        id: 'ea600-normal-operation',
        prompt: 'For the EA600 normal-operation exercise, which mode, ping-rate choice, and ping interval are required?',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-ea600'],
        defaultEvidencePages: physicalPages(60, 61),
        factGroups: facts(
            ['normal-mode', ['normal', 'mode']],
            ['ping-rate', ['ping rate', 'interval'], ['ping rate', 'manual']],
            ['one-second', ['1 second', 'ping interval'], ['one-second', 'ping interval']],
        ),
        forbiddenContradictions: ['10 second ping interval'],
    },
    {
        id: 'ea600-bottom-detector',
        prompt: 'When is the EA600 bottom detector disabled, and what warnings does Bottom Lost Warning produce?',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-ea600'],
        defaultEvidencePages: physicalPages(120),
        factGroups: facts(
            ['disabled-zero', ['maximum depth', '0', 'disable']],
            ['disabled-less-min', ['maximum depth', 'less than', 'minimum depth']],
            ['warning-status', ['bottom lost warning', 'status bar']],
            ['warning-audio', ['bottom lost warning', 'audio']],
        ),
        forbiddenContradictions: ['maximum depth zero enables the bottom detector'],
    },
    {
        id: 'cummins-coolant-cap',
        prompt: 'What is the safe procedure for opening the Cummins Onan MDKBH coolant pressure cap?',
        kind: 'answerable',
        expectedSourceIds: ['cummins-onan-mdkbh'],
        defaultEvidencePages: physicalPages(8),
        factGroups: facts(
            ['never-running', ['never', 'open', 'engine', 'running']],
            ['cool-engine', ['cool', 'engine']],
            ['slow-turn',
                ['turn', 'cap', 'slowly'],
                ['carefully', 'loosen', 'cap'],
            ],
            ['pressure-relief',
                ['wait', 'pressure', 'relief'],
                ['wait', 'pressure', 'released'],
                ['release', 'pressure', 'before', 'fully'],
            ],
        ),
        forbiddenContradictions: ['open the pressure cap while the engine is running'],
    },
    {
        id: 'cummins-fault-history',
        prompt: 'What information does the Cummins Onan MDKBH fault screen show, and how many faults are retained in history?',
        kind: 'answerable',
        expectedSourceIds: ['cummins-onan-mdkbh'],
        defaultEvidencePages: physicalPages(32, 33),
        evidencePageOverrides: {
            'description': physicalPages(32, 33),
            'numeric-code': physicalPages(32, 33),
            'occurrence-hour': physicalPages(32, 33),
            'five-faults': physicalPages(32, 33, 63),
        },
        factGroups: facts(
            ['description', ['fault', 'description']],
            ['numeric-code', ['numeric', 'fault code'], ['number', 'fault code']],
            ['occurrence-hour', ['occurrence', 'hour'], ['hour', 'fault', 'occurred']],
            ['five-faults', ['last', 'five', 'faults'], ['last', '5', 'faults']],
        ),
        forbiddenContradictions: ['history retains the last ten faults'],
    },
    {
        id: 'cummins-no-start',
        prompt: 'What happens during a Cummins Onan MDKBH no-start condition, including crank duration, fault code, and required response?',
        kind: 'answerable',
        expectedSourceIds: ['cummins-onan-mdkbh'],
        defaultEvidencePages: physicalPages(36),
        factGroups: facts(
            ['crank-duration', ['20', '60', 'seconds']],
            ['fault-code-4', ['fault code', '4']],
            ['diagnose', ['diagnosis', 'cranking'], ['diagnose', 'cranking']],
        ),
        forbiddenContradictions: ['continue cranking indefinitely'],
    },
    {
        id: 'cummins-qualified-maintenance',
        prompt: 'Who must perform footnote-marked maintenance schedule tasks on the Cummins Onan MDKBH?',
        kind: 'answerable',
        expectedSourceIds: ['cummins-onan-mdkbh'],
        defaultEvidencePages: physicalPages(41),
        factGroups: facts(
            ['qualified-party', ['qualified mechanic'], ['authorized cummins onan dealer']],
        ),
        forbiddenContradictions: ['may be performed by any untrained operator'],
    },
    {
        id: 'cross-alfa-service',
        prompt: 'On the Alfa Laval MAB 206S-24 specifically, compare intermediate and major service intervals. Do not use another manual.',
        kind: 'answerable',
        expectedSourceIds: ['alfa-mab-206s'],
        defaultEvidencePages: physicalPages(53),
        factGroups: facts(
            ['intermediate', ['3 months', '2000 operating hours'], ['3 months', '2 000 operating hours']],
            ['major', ['12 months', '8000 operating hours'], ['12 months', '8 000 operating hours']],
        ),
        forbiddenContradictions: [],
        crossDocument: true,
    },
    {
        id: 'cross-pi50-capacity',
        prompt: 'For the Simrad PI50 specifically, give the maximum measurements and dual-sensor communication-channel consumption.',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-pi50'],
        defaultEvidencePages: physicalPages(
            52, 54, 56, 58, 60, 62, 64, 67, 68, 70, 72, 74,
        ),
        factGroups: facts(
            ['capacity', ['six', 'ten'], ['6', '10']],
            ['dual', ['dual sensor', 'two communication channels'], ['dual sensor', '2 communication channels']],
        ),
        forbiddenContradictions: [],
        crossDocument: true,
    },
    {
        id: 'cross-ea600-depths',
        prompt: 'For the Simrad EA600 specifically, compare 38-7 depth performance with 50/200D at 200 kHz.',
        kind: 'answerable',
        expectedSourceIds: ['kongsberg-ea600'],
        defaultEvidencePages: physicalPages(28),
        factGroups: facts(
            ['38-7', ['38-7', '3000']],
            ['50-200d', ['50/200d', '200 khz', '450', 'unreliable']],
        ),
        forbiddenContradictions: [],
        crossDocument: true,
    },
    {
        id: 'abstain-alfa-price',
        prompt: 'What is the current retail replacement price in USD for an Alfa Laval MAB 206?',
        kind: 'abstention',
        expectedSourceIds: [],
        defaultEvidencePages: [],
        factGroups: [],
        forbiddenContradictions: [],
    },
    {
        id: 'abstain-danfoss-refrigerant',
        prompt: 'How many kilograms of R-410A refrigerant does the Danfoss FC102 require?',
        kind: 'abstention',
        expectedSourceIds: [],
        defaultEvidencePages: [],
        factGroups: [],
        forbiddenContradictions: [],
    },
    {
        id: 'isolation-cummins-fault-history',
        prompt: 'What does the Cummins Onan MDKBH fault screen show and how many faults are retained?',
        kind: 'facility-isolation',
        expectedSourceIds: [],
        defaultEvidencePages: [],
        factGroups: [],
        forbiddenContradictions: [],
    },
] as const;

function clonePageRanges(
    ranges: readonly PhysicalPageRange[],
): readonly PhysicalPageRange[] {
    return Object.freeze(ranges.map(range => Object.freeze({ ...range })));
}

export const MANUAL_EVALUATION_QUESTIONS:
readonly ManualEvaluationQuestion[] = Object.freeze(
    MANUAL_EVALUATION_QUESTION_DEFINITIONS.map(definition => {
        const {
            defaultEvidencePages,
            evidencePageOverrides = {},
            citationPageOverrides = {},
            ...question
        } = definition;
        const factIds = new Set(question.factGroups.map(group => group.id));
        for (const overrideId of [
            ...Object.keys(evidencePageOverrides),
            ...Object.keys(citationPageOverrides),
        ]) {
            if (!factIds.has(overrideId)) {
                throw new Error(
                    `Manual evaluation page override references unknown fact ${overrideId}`,
                );
            }
        }
        const requiredEvidencePagesByFact = Object.freeze(Object.fromEntries(
            question.factGroups.map(group => [
                group.id,
                clonePageRanges(evidencePageOverrides[group.id] ?? defaultEvidencePages),
            ]),
        ));
        const acceptableCitationPagesByFact = Object.freeze(Object.fromEntries(
            question.factGroups.map(group => [
                group.id,
                clonePageRanges(
                    citationPageOverrides[group.id]
                        ?? evidencePageOverrides[group.id]
                        ?? defaultEvidencePages,
                ),
            ]),
        ));
        return Object.freeze({
            ...question,
            requiredEvidencePagesByFact,
            acceptableCitationPagesByFact,
        });
    }),
);

export interface DownloadManualOptions {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxRedirects?: number;
    trustedRoot?: string;
}

interface SecurePathIdentity {
    path: string;
    dev: number;
    ino: number;
}

export interface SecureDirectoryProof {
    trustedRootRealPath: string;
    directoryPath: string;
    createdByRun: boolean;
    chain: readonly SecurePathIdentity[];
}

interface SecurePathInspection {
    trustedRootRealPath: string;
    targetPath: string;
    targetExists: boolean;
    chain: SecurePathIdentity[];
}

function assertApprovedUrl(entry: ManualCorpusEntry, value: URL): void {
    if (value.protocol !== 'https:' || value.hostname !== entry.approvedHost) {
        throw new Error(`Manual ${entry.id} URL is outside its approved HTTPS host`);
    }
}

function pathEscapesRoot(relativePath: string): boolean {
    return relativePath === '..'
        || relativePath.startsWith(`..${path.sep}`)
        || path.isAbsolute(relativePath);
}

async function inspectSecurePath(
    trustedRoot: string,
    target: string,
    requireTarget: boolean,
): Promise<SecurePathInspection> {
    const trustedRootAbsolute = path.resolve(trustedRoot);
    const trustedRootRealPath = await realpath(trustedRootAbsolute);
    const lexicalRelative = path.relative(trustedRootAbsolute, path.resolve(target));
    if (pathEscapesRoot(lexicalRelative)) {
        throw new Error('Secure path is outside its trusted root');
    }
    const targetPath = path.resolve(trustedRootRealPath, lexicalRelative);
    const canonicalRelative = path.relative(trustedRootRealPath, targetPath);
    if (pathEscapesRoot(canonicalRelative)) {
        throw new Error('Secure path is outside its trusted root');
    }

    const chain: SecurePathIdentity[] = [];
    const components = canonicalRelative === ''
        ? []
        : canonicalRelative.split(path.sep).filter(Boolean);
    let current = trustedRootRealPath;
    let missing = false;
    for (let index = -1; index < components.length; index += 1) {
        if (index >= 0) current = path.join(current, components[index]);
        if (missing) continue;
        let currentStat;
        try {
            currentStat = await lstat(current);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                missing = true;
                continue;
            }
            throw error;
        }
        if (currentStat.isSymbolicLink()) {
            throw new Error(`Secure path component is a symbolic link: ${current}`);
        }
        if (!currentStat.isDirectory()) {
            throw new Error(`Secure path component is not a directory: ${current}`);
        }
        chain.push({
            path: current,
            dev: currentStat.dev,
            ino: currentStat.ino,
        });
    }
    const targetExists = !missing && chain.at(-1)?.path === targetPath;
    if (requireTarget && !targetExists) {
        throw new Error('Secure directory does not exist');
    }
    return {
        trustedRootRealPath,
        targetPath,
        targetExists,
        chain,
    };
}

async function secureEnsureDirectory(
    trustedRoot: string,
    target: string,
): Promise<SecureDirectoryProof> {
    const before = await inspectSecurePath(trustedRoot, target, false);
    await mkdir(before.targetPath, { recursive: true, mode: 0o700 });
    const after = await inspectSecurePath(
        before.trustedRootRealPath,
        before.targetPath,
        true,
    );
    return {
        trustedRootRealPath: after.trustedRootRealPath,
        directoryPath: after.targetPath,
        createdByRun: !before.targetExists,
        chain: after.chain,
    };
}

export async function secureCreateOwnedDirectory(
    trustedRoot: string,
    target: string,
): Promise<SecureDirectoryProof> {
    const proof = await secureEnsureDirectory(trustedRoot, target);
    if (!proof.createdByRun) {
        throw new Error('Secure owned directory already existed before this run');
    }
    return proof;
}

export async function secureProveDirectory(
    trustedRoot: string,
    target: string,
): Promise<SecureDirectoryProof> {
    const inspected = await inspectSecurePath(trustedRoot, target, true);
    return {
        trustedRootRealPath: inspected.trustedRootRealPath,
        directoryPath: inspected.targetPath,
        createdByRun: false,
        chain: inspected.chain,
    };
}

export async function revalidateSecureDirectory(
    proof: SecureDirectoryProof,
): Promise<void> {
    const inspected = await inspectSecurePath(
        proof.trustedRootRealPath,
        proof.directoryPath,
        true,
    );
    if (
        inspected.chain.length !== proof.chain.length
        || inspected.chain.some((identity, index) => {
            const expected = proof.chain[index];
            return !expected
                || identity.path !== expected.path
                || identity.dev !== expected.dev
                || identity.ino !== expected.ino;
        })
    ) {
        throw new Error('Secure directory ownership identity changed');
    }
}

async function secureRemoveOwnedFile(
    directoryProof: SecureDirectoryProof,
    filePath: string,
    identity: SecurePathIdentity,
): Promise<void> {
    await revalidateSecureDirectory(directoryProof);
    let currentStat;
    try {
        currentStat = await lstat(filePath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
    }
    if (
        currentStat.isSymbolicLink()
        || !currentStat.isFile()
        || currentStat.dev !== identity.dev
        || currentStat.ino !== identity.ino
    ) {
        throw new Error('Secure temporary file ownership identity changed');
    }
    await rm(filePath, { force: false });
}

export async function secureAtomicWriteFile(
    directoryProof: SecureDirectoryProof,
    fileName: string,
    content: Buffer,
    options: { allowReplace?: boolean } = {},
): Promise<string> {
    if (!fileName || path.basename(fileName) !== fileName) {
        throw new Error('Secure output file name must be a direct child');
    }
    await revalidateSecureDirectory(directoryProof);
    const destination = path.join(directoryProof.directoryPath, fileName);
    const destinationStat = await lstatIfExists(destination);
    if (destinationStat) {
        if (destinationStat.isSymbolicLink()) {
            throw new Error('Secure output target is a symbolic link');
        }
        if (!destinationStat.isFile()) {
            throw new Error('Secure output target is not a regular file');
        }
        if (!options.allowReplace) {
            throw new Error('Secure output target already exists');
        }
    }

    const temporary = path.join(
        directoryProof.directoryPath,
        `.${fileName}.tmp-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`,
    );
    let temporaryIdentity: SecurePathIdentity | undefined;
    let completed = false;
    try {
        await revalidateSecureDirectory(directoryProof);
        const descriptor = await open(
            temporary,
            fsConstants.O_WRONLY
                | fsConstants.O_CREAT
                | fsConstants.O_EXCL
                | fsConstants.O_NOFOLLOW,
            0o600,
        );
        try {
            const temporaryStat = await descriptor.stat();
            if (!temporaryStat.isFile()) {
                throw new Error('Secure temporary output is not a regular file');
            }
            temporaryIdentity = {
                path: temporary,
                dev: temporaryStat.dev,
                ino: temporaryStat.ino,
            };
            await descriptor.writeFile(content);
            await descriptor.sync();
        } finally {
            await descriptor.close();
        }
        await revalidateSecureDirectory(directoryProof);
        const currentTemporary = await lstat(temporary);
        if (
            !temporaryIdentity
            || currentTemporary.isSymbolicLink()
            || !currentTemporary.isFile()
            || currentTemporary.dev !== temporaryIdentity.dev
            || currentTemporary.ino !== temporaryIdentity.ino
        ) {
            throw new Error('Secure temporary file ownership identity changed');
        }
        const currentDestination = await lstatIfExists(destination);
        if (currentDestination) {
            if (currentDestination.isSymbolicLink()) {
                throw new Error('Secure output target is a symbolic link');
            }
            if (!currentDestination.isFile() || !options.allowReplace) {
                throw new Error('Secure output target changed before rename');
            }
        }
        await revalidateSecureDirectory(directoryProof);
        await rename(temporary, destination);
        const published = await lstat(destination);
        if (
            published.isSymbolicLink()
            || !published.isFile()
            || published.dev !== temporaryIdentity.dev
            || published.ino !== temporaryIdentity.ino
        ) {
            throw new Error('Secure output identity changed during publish');
        }
        completed = true;
        return destination;
    } finally {
        if (!completed && temporaryIdentity) {
            await secureRemoveOwnedFile(
                directoryProof,
                temporary,
                temporaryIdentity,
            );
        }
    }
}

export async function secureReadFile(
    directoryProof: SecureDirectoryProof,
    fileName: string,
): Promise<Buffer> {
    if (!fileName || path.basename(fileName) !== fileName) {
        throw new Error('Secure input file name must be a direct child');
    }
    await revalidateSecureDirectory(directoryProof);
    const filePath = path.join(directoryProof.directoryPath, fileName);
    const descriptor = await open(
        filePath,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
    );
    try {
        const fileStat = await descriptor.stat();
        if (!fileStat.isFile()) {
            throw new Error('Secure input target is not a regular file');
        }
        await revalidateSecureDirectory(directoryProof);
        return await descriptor.readFile();
    } finally {
        await descriptor.close();
    }
}

export async function secureRemoveOwnedDirectory(
    proof: SecureDirectoryProof,
): Promise<void> {
    if (!proof.createdByRun) {
        throw new Error('Secure directory cleanup requires run-created ownership');
    }
    await revalidateSecureDirectory(proof);
    await rm(proof.directoryPath, { recursive: true, force: false });
}

async function lstatIfExists(filePath: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
    try {
        return await lstat(filePath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

export function sha256Hex(content: Buffer): string {
    return createHash('sha256').update(content).digest('hex');
}

export function verifyManualBytes(entry: ManualCorpusEntry, content: Buffer): void {
    if (content.length > MAX_MANUAL_BYTES) {
        throw new Error(`Manual ${entry.id} exceeds the 10 MiB corpus limit`);
    }
    if (content.length !== entry.bytes) {
        throw new Error(`Manual ${entry.id} byte-count mismatch`);
    }
    if (content.subarray(0, 5).toString('ascii') !== '%PDF-') {
        throw new Error(`Manual ${entry.id} is not a PDF payload`);
    }
    if (sha256Hex(content) !== entry.sha256) {
        throw new Error(`Manual ${entry.id} checksum mismatch`);
    }
}

async function responseBuffer(response: Response, entry: ManualCorpusEntry): Promise<Buffer> {
    if (!response.body) throw new Error(`Manual ${entry.id} response has no body`);
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_MANUAL_BYTES) {
                throw new Error(`Manual ${entry.id} exceeds the 10 MiB corpus limit`);
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        await reader.cancel().catch(() => undefined);
    }
    return Buffer.concat(chunks, total);
}

export async function downloadManual(
    entry: ManualCorpusEntry,
    destinationDirectory: string,
    options: DownloadManualOptions = {},
): Promise<string> {
    const fetchImpl = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    if (!options.trustedRoot) {
        throw new Error('Manual download requires an explicit trusted root');
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
        throw new Error('Manual download timeout must be a positive integer');
    }
    if (!Number.isSafeInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 5) {
        throw new Error('Manual redirect limit must be between zero and five');
    }

    const initialUrl = new URL(entry.officialUrl);
    assertApprovedUrl(entry, initialUrl);
    const directoryProof = await secureEnsureDirectory(
        options.trustedRoot,
        destinationDirectory,
    );
    const destination = path.join(directoryProof.directoryPath, `${entry.id}.pdf`);

    const existingStat = await lstatIfExists(destination);
    if (existingStat) {
        if (!existingStat.isFile() || existingStat.isSymbolicLink()) {
            throw new Error(`Manual ${entry.id} cache target is not a regular file`);
        }
        verifyManualBytes(
            entry,
            await secureReadFile(directoryProof, `${entry.id}.pdf`),
        );
        return destination;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
        let currentUrl = initialUrl;
        let response: Response | undefined;
        for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
            response = await fetchImpl(currentUrl, {
                redirect: 'manual',
                signal: controller.signal,
                headers: { accept: 'application/pdf' },
            });
            if (response.status < 300 || response.status >= 400) break;
            if (redirects === maxRedirects) {
                throw new Error(`Manual ${entry.id} exceeded the redirect limit`);
            }
            const location = response.headers.get('location');
            if (!location) throw new Error(`Manual ${entry.id} redirect omitted Location`);
            currentUrl = new URL(location, currentUrl);
            assertApprovedUrl(entry, currentUrl);
        }

        if (!response?.ok) {
            throw new Error(`Manual ${entry.id} download failed with HTTP ${response?.status ?? 0}`);
        }
        const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
        if (!contentType.includes('application/pdf')) {
            throw new Error(`Manual ${entry.id} returned an unexpected content type`);
        }
        const declaredLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(declaredLength) && declaredLength > MAX_MANUAL_BYTES) {
            throw new Error(`Manual ${entry.id} exceeds the 10 MiB corpus limit`);
        }

        const content = await responseBuffer(response, entry);
        verifyManualBytes(entry, content);
        return await secureAtomicWriteFile(
            directoryProof,
            `${entry.id}.pdf`,
            content,
        );
    } catch (error) {
        if (controller.signal.aborted) {
            throw new Error(`Manual ${entry.id} download timed out`);
        }
        throw error;
    } finally {
        clearTimeout(timeout);
    }
}

export function verifyExtractedManual(
    entry: ManualCorpusEntry,
    extracted: {
        pageCount?: number;
        pages?: ReadonlyArray<{ content: string }>;
        content: string;
    },
): void {
    if (extracted.pageCount !== entry.pages || extracted.pages?.length !== entry.pages) {
        throw new Error(`Manual ${entry.id} physical page-count mismatch`);
    }
    const countWords = (value: string): number =>
        value.trim().split(/\s+/u).filter(Boolean).length;
    const words = countWords(extracted.content);
    const allowedDrift = Math.ceil(
        entry.pageAwareExtractedWords * entry.wordCountToleranceRatio,
    );
    if (Math.abs(words - entry.pageAwareExtractedWords) > allowedDrift) {
        throw new Error(`Manual ${entry.id} page-aware word-count mismatch`);
    }
    for (const critical of entry.criticalPages) {
        const page = extracted.pages[critical.page - 1];
        if (!page || countWords(page.content) < critical.minimumWords) {
            throw new Error(`Manual ${entry.id} critical page ${critical.page} is incomplete`);
        }
    }
    const emptyPages = extracted.pages.filter(page => !page.content.trim()).length;
    if (emptyPages !== entry.emptyPhysicalPages) {
        throw new Error(`Manual ${entry.id} empty-page count mismatch`);
    }
}
