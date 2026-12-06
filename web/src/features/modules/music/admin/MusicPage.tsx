import { useState } from 'react'
import { Alert, NumberInput, Skeleton, Stack, Text, Title } from '@mantine/core'
import { useForm } from '@mantine/form'
import { notifications } from '@mantine/notifications'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../../../shared/api/client.ts'
import { DetailHeader } from '../../../admin/components/DetailHeader.tsx'
import { UnsavedChangesBar } from '../../../admin/components/UnsavedChangesBar.tsx'
import { UnsavedChangesDialog } from '../../../admin/components/UnsavedChangesDialog.tsx'
import { useUnsavedChangesGuard } from '../../../admin/hooks/useUnsavedChangesGuard.ts'
import {
  dashboardMusicQueryKey,
  fetchMusicSettings,
  musicSettingsQueryKey,
  saveMusicSettings,
  type MusicSettings,
} from '../api.ts'

type FormValues = { maxHeight: number | string; pausedHideMinutes: number | string }

const fields = ['maxHeight', 'pausedHideMinutes'] as const

const toValues = (s: MusicSettings): FormValues => ({ maxHeight: s.maxHeight, pausedHideMinutes: s.pausedHideMinutes })

function changedAreas(values: FormValues, saved: MusicSettings): string[] {
  const areas: string[] = []
  if (values.maxHeight !== saved.maxHeight) areas.push('Höchsthöhe')
  if (values.pausedHideMinutes !== saved.pausedHideMinutes) areas.push('Pausierte ausblenden')
  return areas
}

const errorText = (error: Error) => (error instanceof ApiError ? (error.detail ?? error.message) : error.message)

export function MusicPage() {
  const query = useQuery({ queryKey: musicSettingsQueryKey, queryFn: fetchMusicSettings })
  return (
    <>
      <DetailHeader title="Musik" />
      {query.isPending && (
        <Stack gap="xl" aria-busy="true" aria-label="Einstellungen werden geladen">
          {[0, 1].map((i) => (
            <Stack key={i} gap="xs">
              <Skeleton height={24} width={160} />
              <Skeleton height={40} />
            </Stack>
          ))}
        </Stack>
      )}
      {query.isError && (
        <Alert color="red" title="Die Einstellungen konnten nicht geladen werden.">
          {query.error.message}
        </Alert>
      )}
      {query.data && <MusicForm saved={query.data} />}
    </>
  )
}

function MusicForm({ saved }: { saved: MusicSettings }) {
  const queryClient = useQueryClient()
  const form = useForm<FormValues>({ initialValues: toValues(saved) })
  const [saveError, setSaveError] = useState<string | null>(null)

  const areas = changedAreas(form.values, saved)
  const dirty = areas.length > 0
  const guard = useUnsavedChangesGuard(dirty)

  const mutation = useMutation({
    mutationFn: saveMusicSettings,
    onSuccess: (stored) => {
      queryClient.setQueryData(musicSettingsQueryKey, stored)
      void queryClient.invalidateQueries({ queryKey: musicSettingsQueryKey })
      // The mirror shows the new size and the paused rule with its next poll at the latest.
      void queryClient.invalidateQueries({ queryKey: dashboardMusicQueryKey })
      form.setValues(toValues(stored))
      form.clearErrors()
      setSaveError(null)
      notifications.show({ color: 'green', message: 'Gespeichert.' })
    },
    onError: (error) => {
      const fieldErrors = error instanceof ApiError ? (error.fieldErrors ?? {}) : {}
      const mapped: Record<string, string> = {}
      for (const key of fields) if (fieldErrors[key]) mapped[key] = fieldErrors[key]
      form.setErrors(mapped)
      setSaveError(Object.keys(mapped).length === 0 ? errorText(error) : null)
    },
  })

  const discard = () => {
    form.setValues(toValues(saved))
    form.clearErrors()
    setSaveError(null)
  }

  const save = () => {
    const { maxHeight, pausedHideMinutes } = form.values
    const missing: Record<string, string> = {}
    if (typeof maxHeight !== 'number') missing.maxHeight = 'Gib eine Zahl ein.'
    if (typeof pausedHideMinutes !== 'number') missing.pausedHideMinutes = 'Gib eine Zahl ein.'
    if (typeof maxHeight !== 'number' || typeof pausedHideMinutes !== 'number') {
      form.setErrors(missing)
      return
    }
    form.clearErrors()
    mutation.mutate({ maxHeight, pausedHideMinutes })
  }

  return (
    <>
      <Stack gap="xl">
        <Text size="sm" c="dimmed">
          Zeigt am Spiegel, was gerade in deinen Räumen läuft: Titel, Interpret, Räume und Fortschritt.
        </Text>

        <Stack gap="xs" component="section" aria-labelledby="music-size">
          <Title order={2} size="h3" id="music-size">
            Größe
          </Title>
          <NumberInput
            label="Höchsthöhe"
            description="Musik füllt die Breite seiner Region. Mit mehreren Wiedergaben ist es so hoch wie breit, höchstens so hoch; eine einzelne steht quer und braucht etwa die Hälfte."
            suffix=" px"
            min={320}
            max={2560}
            allowDecimal={false}
            clampBehavior="none"
            {...form.getInputProps('maxHeight')}
          />
        </Stack>

        <Stack gap="xs" component="section" aria-labelledby="music-paused">
          <Title order={2} size="h3" id="music-paused">
            Pausierte Wiedergaben
          </Title>
          <NumberInput
            label="Pausierte ausblenden nach"
            description="0 = pausierte nie zeigen"
            suffix=" min"
            min={0}
            max={240}
            allowDecimal={false}
            clampBehavior="none"
            {...form.getInputProps('pausedHideMinutes')}
          />
        </Stack>
      </Stack>

      {dirty && (
        <UnsavedChangesBar areas={areas} saving={mutation.isPending} error={saveError} onDiscard={discard} onSave={save} />
      )}
      <UnsavedChangesDialog opened={guard.asking} onStay={guard.stay} onLeave={guard.leave} />
    </>
  )
}
