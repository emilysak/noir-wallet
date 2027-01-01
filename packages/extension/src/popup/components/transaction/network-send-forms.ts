import type { ComponentType } from 'react'
import type { SendFamily } from '@/services/send/send-family'
import { BitcoinNetworkSendForm } from '../bitcoin/BitcoinNetworkSendForm'
import { EvmNetworkSendForm } from '../evm/EvmNetworkSendForm'
import { NearNetworkSendForm } from '../near/NearNetworkSendForm'
import { standardSendForm, useStandardSend } from './ConfiguredSendTransfer'
import type { RegisteredNetworkSendFormProps } from './network-send-form-shared'

export const networkSendForms = {
  bitcoin: BitcoinNetworkSendForm,
  evm: EvmNetworkSendForm,
  near: NearNetworkSendForm,
  solana: standardSendForm(function useSolana(props) {
    return useStandardSend('solana', props)
  }),
  dash: standardSendForm(function useDash(props) {
    return useStandardSend('dash', props)
  })
} satisfies Record<SendFamily, ComponentType<RegisteredNetworkSendFormProps>>
