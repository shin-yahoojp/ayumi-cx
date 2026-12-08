import {
  PLATFORMS,
  deviceTypeSchema,
  type DeviceType,
  type LocationRule,
  type Platform,
} from '@ayumi-cx/core'
import { useMessages } from '../../i18n/index.js'
import { Checkbox, RadioGroup, RuleBuilder, emptyGroup } from '../../ui/index.js'
import { CheckboxGroup, FactList } from './controls.js'
import type { SectionProps } from './editor-context.js'
import { issuesUnder, type CampaignText } from './issues.js'
import { LocationRuleList } from './location-rules.js'
import { campaignMessages } from './messages.js'
import { useEventNameSuggestions, useSegmentChoices, type SegmentChoices } from './references.js'
import { SegmentPicker } from './segment-picker.js'

const DEVICE_TYPES = deviceTypeSchema.options

function lines(items: readonly string[], none: string) {
  if (items.length === 0) return none
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((item, index) => (
        <li key={`${index}-${item}`}>{item}</li>
      ))}
    </ul>
  )
}

function ruleLines(rules: readonly LocationRule[], m: CampaignText): string[] {
  return rules.map((rule) => `${m[`field_${rule.field}`]} ${m[`op_${rule.operator}`]} ${rule.value}`)
}

function segmentNames(ids: readonly string[], choices: SegmentChoices): string[] {
  return ids.map((id) => choices.segments.find((segment) => segment.id === id)?.name ?? id)
}

function AudienceFacts({
  targeting,
  choices,
  m,
}: {
  targeting: SectionProps['draft']['definition']['targeting']
  choices: SegmentChoices
  m: CampaignText
}) {
  const hasWeb = targeting.platforms.includes('web')
  const hasApps = targeting.platforms.some((platform) => platform !== 'web')
  return (
    <FactList
      facts={[
        [m.platforms, targeting.platforms.map((platform) => m[`platform_${platform}`]).join(', ')],
        [m.audience, m[`audience_${targeting.audience}`]],
        [m.deviceTypes, targeting.deviceTypes?.map((type) => m[`device_${type}`]).join(', ') ?? m.valueNone],
        [m.segmentsInclude, lines(segmentNames(targeting.segments.include, choices), m.valueNone)],
        ...(targeting.segments.include.length > 1
          ? [[m.includeMode, m[`includeMode_${targeting.segments.includeMode}`]] as const]
          : []),
        [m.segmentsExclude, lines(segmentNames(targeting.segments.exclude, choices), m.valueNone)],
        [m.ruleToggle, targeting.rule === undefined ? m.valueNo : m.valueYes],
        ...(hasWeb
          ? [
              [
                `${m.pagesTitle}: ${m.locationInclude}`,
                lines(ruleLines(targeting.pages.include, m), m.locationEverywhere),
              ] as const,
              [
                `${m.pagesTitle}: ${m.locationExclude}`,
                lines(ruleLines(targeting.pages.exclude, m), m.valueNone),
              ] as const,
            ]
          : []),
        ...(hasApps
          ? [
              [
                `${m.screensTitle}: ${m.locationInclude}`,
                lines(ruleLines(targeting.screens.include, m), m.locationEverywhere),
              ] as const,
              [
                `${m.screensTitle}: ${m.locationExclude}`,
                lines(ruleLines(targeting.screens.exclude, m), m.valueNone),
              ] as const,
            ]
          : []),
      ]}
    />
  )
}

export function AudienceSection({ draft, update, issues, readOnly }: SectionProps) {
  const m = useMessages(campaignMessages)
  const choices = useSegmentChoices()
  const eventNames = useEventNameSuggestions()
  const targeting = draft.definition.targeting
  const hasWeb = targeting.platforms.includes('web')
  const hasApps = targeting.platforms.some((platform) => platform !== 'web')

  if (readOnly) return <AudienceFacts targeting={targeting} choices={choices} m={m} />

  return (
    <div className="flex flex-col gap-6">
      <CheckboxGroup<Platform>
        legend={m.platforms}
        values={targeting.platforms}
        disabled={readOnly}
        error={issues.get('definition.targeting.platforms')}
        options={PLATFORMS.map((platform) => ({ value: platform, label: m[`platform_${platform}`] }))}
        onChange={(platforms) => {
          update((next) => {
            next.definition.targeting.platforms = platforms
          })
        }}
      />
      <RadioGroup
        legend={m.audience}
        value={targeting.audience}
        disabled={readOnly}
        options={[
          { value: 'all', label: m.audience_all },
          { value: 'anonymous', label: m.audience_anonymous },
          { value: 'identified', label: m.audience_identified },
        ]}
        onChange={(audience) => {
          update((next) => {
            next.definition.targeting.audience = audience
          })
        }}
      />
      <div className="flex flex-col gap-2">
        <Checkbox
          label={m.restrictDevices}
          checked={targeting.deviceTypes !== undefined}
          disabled={readOnly}
          onChange={(checked) => {
            update((next) => {
              if (checked) next.definition.targeting.deviceTypes = ['mobile']
              else delete next.definition.targeting.deviceTypes
            })
          }}
        />
        {targeting.deviceTypes !== undefined ? (
          <CheckboxGroup<DeviceType>
            legend={m.deviceTypes}
            values={targeting.deviceTypes}
            disabled={readOnly}
            error={issues.get('definition.targeting.deviceTypes')}
            options={DEVICE_TYPES.map((type) => ({ value: type, label: m[`device_${type}`] }))}
            onChange={(deviceTypes) => {
              update((next) => {
                next.definition.targeting.deviceTypes = deviceTypes
              })
            }}
          />
        ) : null}
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-3">
          <SegmentPicker
            legend={m.segmentsInclude}
            hint={m.segmentsIncludeHint}
            selected={targeting.segments.include}
            choices={choices}
            readOnly={readOnly}
            error={issues.get('definition.targeting.segments.include')}
            onChange={(include) => {
              update((next) => {
                next.definition.targeting.segments.include = include
              })
            }}
          />
          {targeting.segments.include.length > 1 ? (
            <RadioGroup
              legend={m.includeMode}
              value={targeting.segments.includeMode}
              disabled={readOnly}
              options={[
                { value: 'any', label: m.includeMode_any },
                { value: 'all', label: m.includeMode_all },
              ]}
              onChange={(includeMode) => {
                update((next) => {
                  next.definition.targeting.segments.includeMode = includeMode
                })
              }}
            />
          ) : null}
        </div>
        <SegmentPicker
          legend={m.segmentsExclude}
          selected={targeting.segments.exclude}
          choices={choices}
          readOnly={readOnly}
          error={issues.get('definition.targeting.segments.exclude')}
          onChange={(exclude) => {
            update((next) => {
              next.definition.targeting.segments.exclude = exclude
            })
          }}
        />
      </div>
      <div className="flex flex-col gap-3">
        <Checkbox
          label={m.ruleToggle}
          checked={targeting.rule !== undefined}
          disabled={readOnly}
          onChange={(checked) => {
            update((next) => {
              if (checked) next.definition.targeting.rule = emptyGroup()
              else delete next.definition.targeting.rule
            })
          }}
        />
        {targeting.rule !== undefined ? (
          <RuleBuilder
            label={m.ruleLabel}
            value={targeting.rule}
            eventNames={eventNames}
            disabled={readOnly}
            onChange={(rule) => {
              update((next) => {
                next.definition.targeting.rule = rule
              })
            }}
          />
        ) : null}
        {issuesUnder(issues, 'definition.targeting.rule') > 0 ? (
          <p className="text-xs font-semibold text-danger">{m.ruleInvalid}</p>
        ) : null}
      </div>
      {hasWeb ? (
        <section className="flex flex-col gap-4">
          <h3 className="text-sm font-semibold text-ink">{m.pagesTitle}</h3>
          <LocationRuleList
            legend={m.locationInclude}
            rules={targeting.pages.include}
            fields={['path', 'url']}
            issues={issues}
            path="definition.targeting.pages.include"
            readOnly={readOnly}
            onChange={(rules) => {
              update((next) => {
                next.definition.targeting.pages.include = rules
              })
            }}
          />
          <LocationRuleList
            legend={m.locationExclude}
            rules={targeting.pages.exclude}
            fields={['path', 'url']}
            issues={issues}
            path="definition.targeting.pages.exclude"
            readOnly={readOnly}
            onChange={(rules) => {
              update((next) => {
                next.definition.targeting.pages.exclude = rules
              })
            }}
          />
        </section>
      ) : null}
      {hasApps ? (
        <section className="flex flex-col gap-4">
          <h3 className="text-sm font-semibold text-ink">{m.screensTitle}</h3>
          <LocationRuleList
            legend={m.locationInclude}
            rules={targeting.screens.include}
            fields={['screen']}
            issues={issues}
            path="definition.targeting.screens.include"
            readOnly={readOnly}
            onChange={(rules) => {
              update((next) => {
                next.definition.targeting.screens.include = rules
              })
            }}
          />
          <LocationRuleList
            legend={m.locationExclude}
            rules={targeting.screens.exclude}
            fields={['screen']}
            issues={issues}
            path="definition.targeting.screens.exclude"
            readOnly={readOnly}
            onChange={(rules) => {
              update((next) => {
                next.definition.targeting.screens.exclude = rules
              })
            }}
          />
        </section>
      ) : null}
    </div>
  )
}
