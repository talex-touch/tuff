import type { PreviewAbility } from '@talex-touch/utils/core-box/preview'
import { AdvancedExpressionAbility } from './advanced-expression-ability'
import { BasicExpressionAbility } from './basic-expression-ability'
import { ChemistryMolarMassAbility } from './chemistry-molar-mass-ability'
import { ColorPreviewAbility } from './color-ability'
import { CryptoUnitAbility } from './crypto-unit-ability'
import { CurrencyPreviewAbility } from './currency-ability'
import { DeveloperConversionAbility } from './developer-conversion-ability'
import { EnhancedTimeAbility } from './enhanced-time-ability'
import { LineToolsAbility } from './line-tools-ability'
import { PercentageAbility } from './percentage-ability'
import { RadixConversionAbility } from './radix-ability'
import { ScientificConstantsAbility } from './scientific-constants-ability'
import { TextStatsAbility } from './text-stats-ability'
import { TimeDeltaAbility } from './time-delta-ability'
import { UnitConversionAbility } from './unit-conversion-ability'

export function registerDefaultPreviewAbilities(registry: {
  register: (ability: PreviewAbility) => void
}): void {
  registry.register(new AdvancedExpressionAbility()) // Higher priority for advanced math
  registry.register(new BasicExpressionAbility())
  registry.register(new DeveloperConversionAbility())
  registry.register(new UnitConversionAbility())
  registry.register(new RadixConversionAbility())
  registry.register(new ScientificConstantsAbility())
  registry.register(new ChemistryMolarMassAbility())
  registry.register(new ColorPreviewAbility())
  registry.register(new EnhancedTimeAbility())
  registry.register(new TimeDeltaAbility())
  registry.register(new CryptoUnitAbility())
  registry.register(new CurrencyPreviewAbility())
  registry.register(new PercentageAbility())
  registry.register(new LineToolsAbility())
  registry.register(new TextStatsAbility())
}
