// 公式ソフト（MAXM86161EVKitGui の RegisterMap: maxm86161Map, kx122_1037Map, systemMap）と同じレジスタマップ。
// 公式の表に無い PPG2_ADC_RGE と PDBIAS2 は、レジスタの値の説明のために加えた（MAXM86161 では使わない）。
// fields: [名前, 上のビット, 下のビット]
import { Target } from './protocol.js';

const R = (name, addr, fields, ro = false) => ({ name, addr, fields, ro });

export const REGISTER_MAPS = [
  {
    chip: 'MAXM86161', target: Target.OPTICAL, sections: [
      { name: 'Status', regs: [
        R('Interrupt Status 1', 0x00, [['A_FULL', 7, 7], ['DATA_RDY', 6, 6], ['ALC_OVF', 5, 5], ['PROX_INT', 4, 4], ['LED_COMPB', 3, 3], ['DIE_TEMP_RDY', 2, 2], ['PWR_RDY', 0, 0]], true),
        R('Interrupt Status 2', 0x01, [['SHA_DONE', 0, 0]], true),
        R('Interrupt Enable 1', 0x02, [['A_FULL_EN', 7, 7], ['DATA_RDY_EN', 6, 6], ['ALC_OVF_EN', 5, 5], ['PROX_INT_EN', 4, 4], ['LED_COMPB_EN', 3, 3], ['DIE_TEMP_RDY_EN', 2, 2]]),
        R('Interrupt Enable 2', 0x03, [['SHA_DONE_EN', 0, 0]]),
      ] },
      { name: 'System Control', regs: [
        R('System Control', 0x0d, [['SINGLE_PPG', 3, 3], ['LP_MODE', 2, 2], ['SHDN', 1, 1], ['RESET', 0, 0]]),
      ] },
      { name: 'PPG Configuration', regs: [
        R('PPG Sync Control', 0x10, [['TIME_STAMP_EN', 7, 7], ['DAC_CODE_CHG_TAG', 6, 6], ['SW_FORCE_SYNC', 4, 4], ['GPIO_CTRL', 3, 0]]),
        R('PPG Configuration 1', 0x11, [['ALC_DISABLE', 7, 7], ['ADD_OFFSET', 6, 6], ['PPG2_ADC_RGE', 5, 4], ['PPG1_ADC_RGE', 3, 2], ['PPG_TINT', 1, 0]]),
        R('PPG Configuration 2', 0x12, [['PPG_SR', 7, 3], ['SMP_AVE', 2, 0]]),
        R('PPG Configuration 3', 0x13, [['LED_SETLNG', 7, 6], ['DIG_FILT_SEL', 5, 5], ['BURST_RATE', 2, 1], ['BURST_EN', 0, 0]]),
        R('Prox Interrupt Threshold', 0x14, [['PROX_INT_THRESH', 7, 0]]),
        R('Photo Diode Bias', 0x15, [['PDBIAS2', 6, 4], ['PDBIAS1', 2, 0]]),
      ] },
      { name: 'PPG Picket Fence Detect and Replace', regs: [
        R('Picket Fence', 0x16, [['PF_ENABLE', 7, 7], ['PF_ORDER', 6, 6], ['IIR_TC', 5, 4], ['IIR_INIT_VALUE', 3, 2], ['THRESHOLD_SIGMA_MULT', 1, 0]]),
      ] },
      { name: 'LED Sequence Control', regs: [
        R('LED Sequence Register 1', 0x20, [['LEDC2', 7, 4], ['LEDC1', 3, 0]]),
        R('LED Sequence Register 2', 0x21, [['LEDC4', 7, 4], ['LEDC3', 3, 0]]),
        R('LED Sequence Register 3', 0x22, [['LEDC6', 7, 4], ['LEDC5', 3, 0]]),
      ] },
      { name: 'LED Pulse Amplitude', regs: [
        R('LED1 PA', 0x23, [['LED1_DRV', 7, 0]]),
        R('LED2 PA', 0x24, [['LED2_DRV', 7, 0]]),
        R('LED3 PA', 0x25, [['LED3_DRV', 7, 0]]),
        R('LED Pilot PA', 0x29, [['PILOT_PA', 7, 0]]),
        R('LED Range 1', 0x2a, [['LED3_RGE', 5, 4], ['LED2_RGE', 3, 2], ['LED1_RGE', 1, 0]]),
      ] },
      { name: 'PPG1_HI_RES_DAC', regs: [1, 2, 3, 4, 5, 6].map((i) => R(`S${i} Hi Res DAC1`, 0x2b + i, [[`S${i}_HRES_DAC1_OVR`, 7, 7], [`S${i}_HRES_DAC1`, 5, 0]])) },
      { name: 'PPG2_HI_RES_DAC', regs: [1, 2, 3, 4, 5, 6].map((i) => R(`S${i} Hi Res DAC2`, 0x31 + i, [[`S${i}_HRES_DAC2_OVR`, 7, 7], [`S${i}_HRES_DAC2`, 5, 0]])) },
      { name: 'Die Temperature', regs: [
        R('Die Temperature Configuration', 0x40, [['TEMP_EN', 0, 0]]),
        R('Die Temperature Integer', 0x41, [['TEMP_TINT', 7, 0]], true),
        R('Die Temperature Fraction', 0x42, [['TEMP_TFRAC', 3, 0]], true),
      ] },
      { name: 'DAC Calibration', regs: [
        R('DAC Calibration Enable', 0x50, [['CAL_DAC_COMPLETE', 6, 6], ['CAL_DAC1_OOR', 4, 4], ['START_CAL', 2, 2]]),
      ] },
      { name: 'SHA256', regs: [
        R('SHA Command', 0xf0, [['SHA_CMD', 7, 0]]),
        R('SHA Configuration', 0xf1, [['SHA_EN', 1, 1], ['SHA_START', 0, 0]]),
      ] },
      { name: 'Memory', regs: [
        R('Memory Control', 0xf2, [['MEM_WR_EN', 1, 1], ['BANK_SEL', 0, 0]]),
        R('Memory Index', 0xf3, [['MEM_IDX', 7, 0]]),
        R('Memory Data', 0xf4, [['MEM_DATA', 7, 0]]),
      ] },
      { name: 'Part ID', regs: [
        R('Revision ID', 0xfe, [['REV_ID', 7, 0]], true),
        R('Part ID', 0xff, [['PART_ID', 7, 0]], true),
      ] },
    ],
  },
  {
    chip: 'KX122-1037', target: Target.ACCEL, sections: [
      { name: 'Control Registers', regs: [
        R('Control 1', 0x18, [['PC1', 7, 7], ['GSEL', 4, 3]]),
        R('ODR Control', 0x1b, [['OSA', 3, 0]]),
      ] },
    ],
  },
];

// 公式の systemMap（nRF と NIM）。値はレジスタではなく、コマンドで読み書きする。
export const SYSTEM_ITEMS = [
  { key: 'rtcPrescale', name: 'NRF_RTCPRESCALE', field: 'RTCPRESCALE', bits: 8 },
  { key: 'vled', name: 'NRF_CONFIG_VLED', field: 'CONFIG_VLED', bits: 1 },
  { key: 'vdd', name: 'NRF_CONFIG_VDD', field: 'CONFIG_VDD', bits: 1 },
  { key: 'vddLdo', name: 'NRF_CONFIG_VDDLDO', field: 'CONFIG_VDDLDO', bits: 5 },
  { key: 'bbstIset', name: 'NRF_CONFIG_BBST1', field: 'BBstIset', bits: 3 },
  { key: 'bbstVset', name: 'NRF_CONFIG_BBST2', field: 'BBstVset', bits: 5 },
  { key: 'connParams', name: 'NRF_CONNPARMS', field: 'CONNPARAMS', bits: 5 },
  { key: 'externalFclk', name: 'NIM_ENABLE_FCLK', field: 'ENABLE_FCLK', bits: 1 },
];

export const allRegisters = (map) => map.sections.flatMap((s) => s.regs);
