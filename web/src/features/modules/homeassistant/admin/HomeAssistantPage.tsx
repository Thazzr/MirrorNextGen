import { useState } from 'react'
import { Alert, Button, Group, NumberInput, Skeleton, Stack, Switch, Text, TextInput, Title } from '@mantine/core'
import { useForm } from '@mantine/form'
import { notifications } from '@mantine/notifications'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../../../shared/api/client.ts'
import { DetailHeader } from '../../../admin/components/DetailHeader.tsx'
import { SecretField } from '../../../admin/components/SecretField.tsx'
import { UnsavedChangesBar } from '../../../admin/components/UnsavedChangesBar.tsx'
import { UnsavedChangesDialog } from '../../../admin/components/UnsavedChangesDialog.tsx'
import { useUnsavedChangesGuard } from '../../../admin/hooks/useUnsavedChangesGuard.ts'
import {
  dashboardHomeAssistantQueryKey,
  fetchHomeAssistantSettings,
  homeAssistantSettingsQueryKey,
  saveHomeAssistantSettings,
  testHomeAssistant,
  type HomeAssistantSettings,
  type HomeAssistantSettingsUpdate,
} from '../api.ts'

type FormValues = {
  url: string
  token: string
  clearToken: boolean
  entityId: string
  displayOffWhenAway: boolean
  refreshSeconds: number | string
}

const fields = ['url', 'token', 'entityId', 'refreshSeconds'] as const

const toValues = (s: HomeAssistantSettings): FormValues => ({
  url: s.url,
  token: '',
  clearToken: false,
  entityId: s.entityId,
  displayOffWhenAway: s.displayOffWhenAway,
  refreshSeconds: s.refreshSeconds,
})

function changedAreas(values: FormValues, saved: HomeAssistantSettings): string[] {
  const areas: string[] = []
  if (values.url.trim() !== saved.url) areas.push('Adresse')
  if (values.token !== '' || values.clearToken) areas.push('Token')
  if (values.entityId.trim() !== saved.entityId) areas.push('Sensor')
  if (values.displayOffWhenAway !== saved.displayOffWhenAway) areas.push('Bildschirm aus bei Abwesenheit')
  if (values.refreshSeconds !== saved.refreshSeconds) areas.push('Abfrageintervall')
  return areas
}

/** Body of save and test alike: the token only when typed, `clearToken` only when removing. */
function bodyOf(values: FormValues, refreshSeconds: number): HomeAssistantSettingsUpdate {
  return {
    url: values.url.trim(),
    ...(values.token !== '' && !values.clearToken ? { token: values.token } : {}),
    ...(values.clearToken ? { clearToken: true } : {}),
    entityId: values.entityId.trim(),
    displayOffWhenAway: values.displayOffWhenAway,
    refreshSeconds,
  }
}

const errorText = (error: Error) => (error instanceof ApiError ? (error.detail ?? error.message) : error.message)

function mapFieldErrors(error: Error): Record<string, string> {
  const fieldErrors = error instanceof ApiError ? (error.fieldErrors ?? {}) : {}
  const mapped: Record<string, string> = {}
  for (const key of fields) if (fieldErrors[key]) mapped[key] = fieldErrors[key]
  return mapped
}

export function HomeAssistantPage() {
  const query = useQuery({ queryKey: homeAssistantSettingsQueryKey, queryFn: fetchHomeAssistantSettings })
  return (
    <>
      <DetailHeader title="Home Assistant" />
      {query.isPending && (
        <Stack gap="xl" aria-busy="true" aria-label="Einstellungen werden geladen">
          {[0, 1, 2].map((i) => (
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
      {query.data && <HomeAssistantForm saved={query.data} />}
    </>
  )
}

function HomeAssistantForm({ saved }: { saved: HomeAssistantSettings }) {
  const queryClient = useQueryClient()
  // A test result describes the values it was run with: any edit makes it stale.
  const test = useMutation({ mutationFn: testHomeAssistant })
  const form = useForm<FormValues>({ initialValues: toValues(saved), onValuesChange: () => test.reset() })
  const [saveError, setSaveError] = useState<string | null>(null)

  const areas = changedAreas(form.values, saved)
  const dirty = areas.length > 0
  const guard = useUnsavedChangesGuard(dirty)

  const mutation = useMutation({
    mutationFn: saveHomeAssistantSettings,
    onSuccess: (stored) => {
      queryClient.setQueryData(homeAssistantSettingsQueryKey, stored)
      void queryClient.invalidateQueries({ queryKey: homeAssistantSettingsQueryKey })
      void queryClient.invalidateQueries({ queryKey: dashboardHomeAssistantQueryKey })
      form.setValues(toValues(stored))
      form.clearErrors()
      setSaveError(null)
      notifications.show({ color: 'green', message: 'Gespeichert.' })
    },
    onError: (error) => {
      const mapped = mapFieldErrors(error)
      form.setErrors(mapped)
      setSaveError(Object.keys(mapped).length === 0 ? errorText(error) : null)
    },
  })

  const discard = () => {
    form.setValues(toValues(saved))
    form.clearErrors()
    setSaveError(null)
  }

  /** The refresh interval as a number, or a field error when the input is empty. */
  const numberOrError = (): number | null => {
    const { refreshSeconds } = form.values
    if (typeof refreshSeconds === 'number') return refreshSeconds
    form.setErrors({ refreshSeconds: 'Gib eine Zahl ein.' })
    return null
  }

  const save = () => {
    const refreshSeconds = numberOrError()
    if (refreshSeconds === null) return
    form.clearErrors()
    mutation.mutate(bodyOf(form.values, refreshSeconds))
  }

  const runTest = () => {
    const refreshSeconds = numberOrError()
    if (refreshSeconds === null) return
    form.clearErrors()
    test.mutate(bodyOf(form.values, refreshSeconds), {
      onError: (error) => form.setErrors(mapFieldErrors(error)),
    })
  }

  const rejected = test.error instanceof ApiError && test.error.status === 400
  const testFailure = test.isError ? (rejected ? 'Bitte prüfe die markierten Felder.' : errorText(test.error)) : null

  return (
    <>
      <Stack gap="xl">
        <Text size="sm" c="dimmed">
          Zeigt Hinweise, Küchengeräte, Klingel, Warmwasser und Raumtemperaturen aus Home Assistant am Spiegel.
        </Text>

        <Stack gap="xs" component="section" aria-labelledby="ha-connection">
          <Title order={2} size="h3" id="ha-connection">
            Verbindung
          </Title>
          <TextInput
            label="Adresse"
            description="Adresse von Home Assistant im Heimnetz, ohne Pfad."
            placeholder="http://10.10.20.10:8123"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            {...form.getInputProps('url')}
          />
          <SecretField
            label="Token"
            description="Langlebiges Zugriffstoken des Home-Assistant-Benutzers „Spiegel“ (ohne Admin-Rechte)."
            hasSecret={saved.hasToken}
            value={form.values.token}
            onChange={(v) => form.setFieldValue('token', v)}
            cleared={form.values.clearToken}
            onClearedChange={(v) => form.setFieldValue('clearToken', v)}
            removeLabel="Token entfernen"
            error={form.errors.token as string | undefined}
          />
          <TextInput
            label="Sensor"
            description="Entität mit den Daten für den Spiegel, Vorgabe sensor.spiegel."
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            {...form.getInputProps('entityId')}
          />
          <Group gap="sm">
            <Button variant="default" size="compact-sm" loading={test.isPending} onClick={runTest}>
              Verbindung testen
            </Button>
          </Group>
          {test.data && (
            <Alert color={test.data.ok ? 'green' : 'red'}>{test.data.message}</Alert>
          )}
          {testFailure && <Alert color="red">{testFailure}</Alert>}
        </Stack>

        <Stack gap="xs" component="section" aria-labelledby="ha-display">
          <Title order={2} size="h3" id="ha-display">
            Anzeige
          </Title>
          <Switch
            label="Bildschirm aus, wenn niemand zuhause"
            description="Der Monitor geht aus, solange Home Assistant meldet, dass niemand zuhause ist. Ist Home Assistant nicht erreichbar, bleibt er an."
            {...form.getInputProps('displayOffWhenAway', { type: 'checkbox' })}
          />
          <NumberInput
            label="Abfrageintervall"
            description="Wie oft der Spiegel Home Assistant fragt (10 bis 300 Sekunden)."
            suffix=" Sekunden"
            min={10}
            max={300}
            allowDecimal={false}
            clampBehavior="none"
            {...form.getInputProps('refreshSeconds')}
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
