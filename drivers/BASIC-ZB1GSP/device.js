'use strict';

const { BoundCluster, Cluster, CLUSTER, ZCLDataTypes } = require('zigbee-clusters');
const { DataType } = require('@athombv/data-types');
const SonoffOnOffCluster = require('../../lib/SonoffOnOffCluster');
const SonoffCluster = require('../../lib/SonoffCluster');
const SonoffBase = require('../sonoffbase');
const ActivePoll = require('../../lib/ActivePoll');

Cluster.addCluster(SonoffOnOffCluster);
Cluster.addCluster(SonoffCluster);

const ZIGBEE_EPOCH_SECONDS = 946684800;
const AVAILABILITY_TIMEOUT_MS = 25 * 60 * 1000;
const AVAILABILITY_BOOT_GRACE_MS = 5 * 60 * 1000;
const AVAILABILITY_FAILURE_THRESHOLD = 5;
const AVAILABILITY_FAILURE_BURST_MS = 5000;
const AVAILABILITY_DISABLED_CHECK_MS = 60000;
const EXPORTED_ENERGY_CAPABILITIES = ['meter_power.exported', 'meter_power.exported.today', 'meter_power.exported.month'];
const ENERGY_CAPABILITIES_BY_SETTING = {
    show_exported_energy: EXPORTED_ENERGY_CAPABILITIES,
    show_yesterday_energy: ['meter_power.yesterday'],
};
const ENERGY_SETTING_BY_CAPABILITY = Object.fromEntries(
    Object.entries(ENERGY_CAPABILITIES_BY_SETTING)
        .flatMap(([setting, capabilities]) => capabilities.map(capability => [capability, setting]))
);

const timeStatusType = new DataType(
    0x18,
    'timeStatus',
    1,
    (buffer, value, index) => buffer.writeUInt8(value & 0xff, index),
    (buffer, index) => buffer.readUInt8(index)
);

const TimeCluster = Cluster.getCluster(CLUSTER.TIME.ID);

class SonoffTimeCluster extends TimeCluster {
    static get ATTRIBUTES() {
        return {
            time: { id: 0x0000, type: ZCLDataTypes.uint32 },
            timeStatus: { id: 0x0001, type: timeStatusType },
            timeZone: { id: 0x0002, type: ZCLDataTypes.int32 },
            dstStart: { id: 0x0003, type: ZCLDataTypes.uint32 },
            dstEnd: { id: 0x0004, type: ZCLDataTypes.uint32 },
            dstShift: { id: 0x0005, type: ZCLDataTypes.int32 },
            standardTime: { id: 0x0006, type: ZCLDataTypes.uint32 },
            localTime: { id: 0x0007, type: ZCLDataTypes.uint32 },
            lastSetTime: { id: 0x0008, type: ZCLDataTypes.uint32 },
            validUntilTime: { id: 0x0009, type: ZCLDataTypes.uint32 },
        };
    }
}

class SonoffTimeServerBoundCluster extends BoundCluster {
    constructor(getTimeZone) {
        super();
        this.getTimeZone = getTimeZone;
    }

    get time() {
        return Math.floor(Date.now() / 1000) - ZIGBEE_EPOCH_SECONDS;
    }

    get timeStatus() {
        return 0x07;
    }

    get timeZone() {
        const zone = this.getTimeZone?.();
        const now = new Date();
        if (!zone) return -now.getTimezoneOffset() * 60;

        try {
            const parts = new Intl.DateTimeFormat('en-US', {
                timeZone: zone,
                hourCycle: 'h23',
                year: 'numeric',
                month: 'numeric',
                day: 'numeric',
                hour: 'numeric',
                minute: 'numeric',
                second: 'numeric',
            }).formatToParts(now);
            const values = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
            const localAsUtc = Date.UTC(
                values.year,
                values.month - 1,
                values.day,
                values.hour,
                values.minute,
                values.second
            );
            return Math.round((localAsUtc - Math.floor(now.getTime() / 1000) * 1000) / 1000);
        } catch {
            return -now.getTimezoneOffset() * 60;
        }
    }

    get dstStart() { return 0; }
    get dstEnd() { return 0; }
    get dstShift() { return 0; }
    get standardTime() { return this.localTime; }
    get localTime() { return this.time + this.timeZone; }
    get lastSetTime() { return this.time; }
    get validUntilTime() { return this.time + 86400; }
}

Cluster.addCluster(SonoffTimeCluster);

function buildMinimumLimitsBlock(settings) {
    const values = [32000];
    let currentFlags = 1;
    let voltageFlags = 0;

    if (settings.min_current_enabled) {
        currentFlags |= 2;
        values.push(Math.round(settings.min_current_protect * 1000));
    }
    if (settings.min_voltage_enabled) {
        voltageFlags |= 2;
        values.push(Math.round(settings.min_voltage_protect * 1000));
    }
    values.push(7680000);

    const block = Buffer.alloc(5 + values.length * 4);
    block.writeUInt8(0x04, 0);
    block.writeUInt8(block.length - 2, 1);
    block.writeUInt8(currentFlags, 2);
    block.writeUInt8(voltageFlags, 3);
    block.writeUInt8(1, 4);
    values.forEach((value, index) => block.writeUInt32LE(value, 5 + index * 4));
    return block;
}

function parseMinimumLimitsBlock(block) {
    if (!Buffer.isBuffer(block) || block.length < 13) return {};

    const settings = {
        min_current_enabled: (block[2] & 0x02) !== 0,
        min_voltage_enabled: (block[3] & 0x02) !== 0,
    };
    let offset = 9;

    if (settings.min_current_enabled && offset + 4 <= block.length) {
        settings.min_current_protect = block.readUInt32LE(offset) / 1000;
        offset += 4;
    }
    if (settings.min_voltage_enabled && offset + 4 <= block.length) {
        settings.min_voltage_protect = block.readUInt32LE(offset) / 1000;
    }
    return settings;
}

class SonoffBasicZB1GSP extends SonoffBase {

    async onInit() {
        await super.onInit();
        if (this.hasCapability('meter_power.imported')) {
            await this.removeCapability('meter_power.imported');
        }
        if (await this.applyEnergyCapabilitySettings(this.getSettings())) {
            await this.pollPowerMeasurements();
        }
    }

    shouldRestoreCapability(capability) {
        const setting = ENERGY_SETTING_BY_CAPABILITY[capability];
        if (!setting) return true;
        if (EXPORTED_ENERGY_CAPABILITIES.includes(capability)) {
            return this.getSetting('has_exported_energy') === 'yes'
                && this.getSetting('show_exported_energy') !== false;
        }
        return this.getSetting(setting) !== false;
    }

    async applyEnergyCapabilitySettings(settings) {
        let changed = false;
        for (const [setting, capabilities] of Object.entries(ENERGY_CAPABILITIES_BY_SETTING)) {
            let show = settings[setting] !== false;
            if (setting === 'show_exported_energy') {
                show = show && settings.has_exported_energy === 'yes';
            }
            for (const capability of capabilities) {
                if (show && !this.hasCapability(capability)) {
                    await this.addCapability(capability);
                    changed = true;
                } else if (!show && this.hasCapability(capability)) {
                    await this.removeCapability(capability);
                    changed = true;
                }
            }
        }
        return changed;
    }

    async onNodeInit({ zclNode }) {
        super.onNodeInit({ zclNode });

        const endpoint = zclNode.endpoints[1];
        const onOffCluster = endpoint.clusters.onOff;
        const sonoffCluster = endpoint.clusters[SonoffCluster.NAME];
        this._readings = {};
        this._timeServerBinding = new SonoffTimeServerBoundCluster(
            () => this.homey.clock.getTimezone()
        );
        endpoint.bind(CLUSTER.TIME.NAME, this._timeServerBinding);

        if (onOffCluster) {
            this._onOffReport = value => {
                this.setCapabilityValue('onoff', value).catch(this.error);
                if (!value) this.setCapabilityValue('measure_current', 0).catch(this.error);
                this.pollSoon();
            };
            onOffCluster.removeListener('attr.onOff', this._onOffReport);
            onOffCluster.on('attr.onOff', this._onOffReport);

            this.registerCapabilityListener('onoff', async value => {
                this.pollSoon();
                if (value) return onOffCluster.setOn({}, { waitForResponse: false });
                return onOffCluster.setOff({}, { waitForResponse: false });
            });
        }

        if (sonoffCluster) {
            sonoffCluster.on('attr.network_led', value => {
                if (this.getSetting('network_indicator') !== !!value) {
                    this.setSettings({ network_indicator: !!value }).catch(this.error);
                }
            });
            sonoffCluster.on('attr.outlet_control_protect', value => {
                this.setOutletControlProtectSetting(value);
            });
            sonoffCluster.on('attr.fault_code', value => this.handleFaultCode(value));
            sonoffCluster.on('attr.acCurrentCurrentValue', value => {
                if (this.isValidReading(value)) this.setCurrentReading(value / 1000);
            });
            sonoffCluster.on('attr.acCurrentVoltageValue', value => {
                if (this.isValidReading(value)) {
                    this._readings.voltage = value / 1000;
                    this.setCapabilityValue('measure_voltage', value / 1000).catch(this.error);
                }
            });
            sonoffCluster.on('attr.acCurrentPowerValue', value => {
                if (this.isValidReading(value)) {
                    this._readings.power = this.toSignedValue(value) / 1000;
                    this.setCapabilityValue('measure_power', this._readings.power).catch(this.error);
                }
            });
            sonoffCluster.on('attr.energyToday', value => {
                if (this.isValidReading(value) && this.hasCapability('meter_power.today')) {
                    this.setCapabilityValue('meter_power.today', value / 1000).catch(this.error);
                }
            });
            sonoffCluster.on('attr.energyMonth', value => {
                if (this.isValidReading(value) && this.hasCapability('meter_power.month')) {
                    this.setCapabilityValue('meter_power.month', value / 1000).catch(this.error);
                }
            });
            sonoffCluster.on('attr.energyYesterday', value => {
                if (this.isValidReading(value) && this.hasCapability('meter_power.yesterday')) {
                    this.setCapabilityValue('meter_power.yesterday', value / 1000).catch(this.error);
                }
            });
            sonoffCluster.on('attr.outputEnergyToday', value => {
                if (!this.isValidReading(value)) return;
                this.updateExportedEnergySupport(true)
                    .then(() => {
                        if (this.hasCapability('meter_power.exported.today')) {
                            return this.setCapabilityValue('meter_power.exported.today', value / 1000);
                        }
                    })
                    .catch(this.error);
            });
            sonoffCluster.on('attr.outputEnergyMonth', value => {
                if (!this.isValidReading(value)) return;
                this.updateExportedEnergySupport(true)
                    .then(() => {
                        if (this.hasCapability('meter_power.exported.month')) {
                            return this.setCapabilityValue('meter_power.exported.month', value / 1000);
                        }
                    })
                    .catch(this.error);
            });
            sonoffCluster.on('attr.totalOutputEnergyConsumption', value => {
                if (!this.isValidReading(value)) return;
                this.updateExportedEnergySupport(true)
                    .then(() => this.setExportedTotalEnergy(value))
                    .catch(this.error);
            });
        }

        const meteringCluster = endpoint.clusters.metering;
        if (meteringCluster) {
            meteringCluster.on('attr.currentSummationDelivered', value => this.setTotalEnergy(value));
        }

        await this.pollPowerMeasurements();
        this._powerPollInterval = this.homey.setInterval(() => {
            this.pollPowerMeasurements();
        }, 600000);
        await this.configurePowerReporting();
        await this.checkAttributes();

        const settings = this.getSettings();
        if (settings.inching_control !== undefined) {
            await this.setInching(
                settings.inching_control,
                settings.inching_time || 1,
                settings.inching_mode || 'off'
            ).catch(this.error);
        }

        this.startAvailabilityMonitoring();
        this._activePoll = new ActivePoll(this);
        this._activePoll.start();

        this.log('BASIC-ZB1GSP initialized');
    }

    async onSettings({ newSettings, changedKeys }) {
        const endpoint = this.zclNode.endpoints[1];
        const sonoffCluster = endpoint.clusters[SonoffCluster.NAME];

        if (changedKeys.includes('power_on_behavior')) {
            await endpoint.clusters.onOff.writeAttributes({
                powerOnBehavior: newSettings.power_on_behavior,
            });
        }

        if (changedKeys.includes('network_indicator')) {
            await sonoffCluster.writeAttributes({ network_led: newSettings.network_indicator });
        }

        if (changedKeys.some(key => ['inching_control', 'inching_mode', 'inching_time'].includes(key))) {
            await this.setInching(
                newSettings.inching_control,
                newSettings.inching_time,
                newSettings.inching_mode
            );
        }

        const protectionAttributes = {
            current_protect_enabled: ['acCurrentMaxOverloadEnable', value => Number(value)],
            max_current_protect: ['acCurrentMaxOverload', value => Math.round(value * 1000)],
            voltage_protect_enabled: ['acVoltageMaxOverloadEnable', value => Number(value)],
            max_voltage_protect: ['acVoltageMaxOverload', value => Math.round(value * 1000)],
            power_protect_enabled: ['acPowerMaxOverloadEnable', value => Number(value)],
            max_power_protect: ['acPowerMaxOverload', value => Math.round(value * 1000)],
        };
        const changedProtection = {};
        for (const key of changedKeys) {
            if (protectionAttributes[key]) {
                const [attribute, convert] = protectionAttributes[key];
                changedProtection[attribute] = convert(newSettings[key]);
            }
        }
        if (Object.keys(changedProtection).length > 0) {
            await sonoffCluster.writeAttributes(changedProtection);
        }

        const minimumKeys = [
            'min_current_enabled',
            'min_current_protect',
            'min_voltage_enabled',
            'min_voltage_protect',
        ];
        if (changedKeys.some(key => minimumKeys.includes(key))) {
            await sonoffCluster.writeAttributes({
                limits_of_threshold_value: buildMinimumLimitsBlock(newSettings),
            });
        }

        if (Object.keys(ENERGY_CAPABILITIES_BY_SETTING).some(key => changedKeys.includes(key))) {
            if (await this.applyEnergyCapabilitySettings(newSettings)) {
                await this.pollPowerMeasurements();
            }
        }
    }

    async checkAttributes(attempt = 1) {
        const endpoint = this.zclNode.endpoints[1];
        try {
            const { powerOnBehavior } = await endpoint.clusters.onOff.readAttributes(['powerOnBehavior']);
            if (powerOnBehavior !== undefined) {
                await this.setSettings({ power_on_behavior: powerOnBehavior });
            }
        } catch (error) {
            this.log('Could not read power-on behavior:', error.message);
            this.retrySettingsRead(attempt);
            return;
        }

        try {
            const cluster = endpoint.clusters[SonoffCluster.NAME];
            const attributes = await cluster.readAttributes([
                'network_led',
                'outlet_control_protect',
                'fault_code',
                'limits_of_threshold_value',
                'acCurrentMaxOverloadEnable',
                'acCurrentMaxOverload',
                'acVoltageMaxOverloadEnable',
                'acVoltageMaxOverload',
                'acPowerMaxOverloadEnable',
                'acPowerMaxOverload',
            ]);
            const settings = {};
            if (attributes.network_led !== undefined) settings.network_indicator = !!attributes.network_led;
            if (attributes.outlet_control_protect !== undefined) {
                settings.outlet_control_protect = this.formatOutletControlProtect(attributes.outlet_control_protect);
            }
            if (attributes.fault_code !== undefined) this.handleFaultCode(attributes.fault_code);
            Object.assign(settings, parseMinimumLimitsBlock(attributes.limits_of_threshold_value));
            if (attributes.acCurrentMaxOverloadEnable !== undefined) {
                settings.current_protect_enabled = !!attributes.acCurrentMaxOverloadEnable;
            }
            if (attributes.acCurrentMaxOverload !== undefined) {
                settings.max_current_protect = attributes.acCurrentMaxOverload / 1000;
            }
            if (attributes.acVoltageMaxOverloadEnable !== undefined) {
                settings.voltage_protect_enabled = !!attributes.acVoltageMaxOverloadEnable;
            }
            if (attributes.acVoltageMaxOverload !== undefined) {
                settings.max_voltage_protect = attributes.acVoltageMaxOverload / 1000;
            }
            if (attributes.acPowerMaxOverloadEnable !== undefined) {
                settings.power_protect_enabled = !!attributes.acPowerMaxOverloadEnable;
            }
            if (attributes.acPowerMaxOverload !== undefined) {
                settings.max_power_protect = attributes.acPowerMaxOverload / 1000;
            }
            if (Object.keys(settings).length > 0) await this.setSettings(settings);
        } catch (error) {
            this.log('Could not read BASIC-ZB1GSP settings:', error.message);
            this.retrySettingsRead(attempt);
        }
    }

    retrySettingsRead(attempt) {
        if (attempt >= 3) return;
        if (this._settingsRetryTimer) this.homey.clearTimeout(this._settingsRetryTimer);
        this._settingsRetryTimer = this.homey.setTimeout(() => {
            this._settingsRetryTimer = null;
            this.checkAttributes(attempt + 1).catch(this.error);
        }, attempt * 60000);
    }

    formatOutletControlProtect(value) {
        return Number(value) !== 0 ? 'ON' : 'OFF';
    }

    setOutletControlProtectSetting(value) {
        this.setSettings({ outlet_control_protect: this.formatOutletControlProtect(value) })
            .catch(this.error);
    }

    async pollPowerMeasurements() {
        const endpoint = this.zclNode?.endpoints?.[1];
        const sonoffCluster = endpoint?.clusters?.[SonoffCluster.NAME];
        if (!sonoffCluster) return;

        try {
            const values = await sonoffCluster.readAttributes([
                'acCurrentVoltageValue',
                'acCurrentPowerValue',
                'acCurrentCurrentValue',
                'energyToday',
                'energyMonth',
                'energyYesterday',
                'outputEnergyToday',
                'outputEnergyMonth',
                'totalOutputEnergyConsumption',
            ]);

            if (this.isValidReading(values.acCurrentVoltageValue)) {
                this._readings.voltage = values.acCurrentVoltageValue / 1000;
                await this.setCapabilityValue('measure_voltage', values.acCurrentVoltageValue / 1000);
            }
            if (this.isValidReading(values.acCurrentPowerValue)) {
                this._readings.power = this.toSignedValue(values.acCurrentPowerValue) / 1000;
                await this.setCapabilityValue('measure_power', this.toSignedValue(values.acCurrentPowerValue) / 1000);
            }
            if (this.isValidReading(values.acCurrentCurrentValue)) {
                await this.setCurrentReading(values.acCurrentCurrentValue / 1000);
            }
            if (this.isValidReading(values.energyToday) && this.hasCapability('meter_power.today')) {
                await this.setCapabilityValue('meter_power.today', values.energyToday / 1000);
            }
            if (this.isValidReading(values.energyMonth) && this.hasCapability('meter_power.month')) {
                await this.setCapabilityValue('meter_power.month', values.energyMonth / 1000);
            }
            if (this.isValidReading(values.energyYesterday) && this.hasCapability('meter_power.yesterday')) {
                await this.setCapabilityValue('meter_power.yesterday', values.energyYesterday / 1000);
            }
            const exportReadings = [
                values.outputEnergyToday,
                values.outputEnergyMonth,
                values.totalOutputEnergyConsumption,
            ];
            const hasExportedEnergy = exportReadings.some(value => this.isValidReading(value));
            const allExportReadingsReportedUnsupported = exportReadings.length > 0
                && exportReadings.every(value => value === 0xffffffff);

            if (hasExportedEnergy) {
                await this.updateExportedEnergySupport(true);
            } else if (allExportReadingsReportedUnsupported) {
                await this.updateExportedEnergySupport(false);
            }

            if (this.isValidReading(values.outputEnergyToday) && this.hasCapability('meter_power.exported.today')) {
                await this.setCapabilityValue('meter_power.exported.today', values.outputEnergyToday / 1000);
            }
            if (this.isValidReading(values.outputEnergyMonth) && this.hasCapability('meter_power.exported.month')) {
                await this.setCapabilityValue('meter_power.exported.month', values.outputEnergyMonth / 1000);
            }
            if (this.isValidReading(values.totalOutputEnergyConsumption)) {
                this.setExportedTotalEnergy(values.totalOutputEnergyConsumption);
            }
        } catch (error) {
            this.log('Could not read power measurements:', error.message);
        }

        try {
            const { currentSummationDelivered } = await endpoint.clusters.metering
                .readAttributes(['currentSummationDelivered']);
            this.setTotalEnergy(currentSummationDelivered);
        } catch (error) {
            this.log('Could not read total energy:', error.message);
        }
    }

    async configurePowerReporting() {
        try {
            await this.configureAttributeReporting([
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'acCurrentPowerValue',
                    minInterval: 10,
                    maxInterval: 300,
                    minChange: 5000,
                },
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'acCurrentCurrentValue',
                    minInterval: 10,
                    maxInterval: 300,
                    minChange: 100,
                },
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'energyToday',
                    minInterval: 60,
                    maxInterval: 3600,
                    minChange: 50,
                },
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'energyMonth',
                    minInterval: 60,
                    maxInterval: 3600,
                    minChange: 50,
                },
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'energyYesterday',
                    minInterval: 60,
                    maxInterval: 3600,
                    minChange: 50,
                },
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'outputEnergyToday',
                    minInterval: 60,
                    maxInterval: 3600,
                    minChange: 50,
                },
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'outputEnergyMonth',
                    minInterval: 60,
                    maxInterval: 3600,
                    minChange: 50,
                },
                {
                    endpointId: 1,
                    cluster: SonoffCluster,
                    attributeName: 'totalOutputEnergyConsumption',
                    minInterval: 60,
                    maxInterval: 3600,
                    minChange: 10,
                },
                {
                    endpointId: 1,
                    cluster: CLUSTER.METERING,
                    attributeName: 'currentSummationDelivered',
                    minInterval: 60,
                    maxInterval: 3600,
                    minChange: 10,
                },
            ]);
        } catch (error) {
            this.log('Could not configure power reporting:', error.message);
        }
    }

    setCurrentReading(amps) {
        this._readings.current = amps;
        const current = this.getCapabilityValue('onoff') === false ? 0 : amps;
        return this.setCapabilityValue('measure_current', current).catch(this.error);
    }

    pollSoon() {
        for (const timer of this._pollSoonTimers || []) this.homey.clearTimeout(timer);
        this._pollSoonTimers = [2000, 8000].map(delay => this.homey.setTimeout(() => {
            this.pollPowerMeasurements().catch(this.error);
        }, delay));
    }

    startAvailabilityMonitoring() {
        this._availabilityStartedAt = Date.now();
        const node = this.node;
        if (node && typeof node.handleFrame === 'function') {
            this._originalHandleFrame = node.handleFrame;
            this._availabilityFrameHandler = (...args) => {
                this.recordDeviceActivity().catch(this.error);
                return this._originalHandleFrame.apply(node, args);
            };
            node.handleFrame = this._availabilityFrameHandler;
        }

        const zclNode = this.zclNode;
        if (zclNode && typeof zclNode.sendFrame === 'function') {
            this._originalSendFrame = zclNode.sendFrame;
            this._availabilitySendFrame = async (...args) => {
                try {
                    return await this._originalSendFrame.apply(zclNode, args);
                } catch (error) {
                    this.recordSendFailure(error);
                    throw error;
                }
            };
            zclNode.sendFrame = this._availabilitySendFrame;
        }

        this.recordDeviceActivity().catch(this.error);
    }

    async recordDeviceActivity() {
        this._lastDeviceActivity = Date.now();
        this._sendFailures = 0;
        if (!this.getAvailable()) await this.setAvailable().catch(this.error);
        this.scheduleAvailabilityCheck();
    }

    scheduleAvailabilityCheck() {
        if (this._availabilityTimer) this.homey.clearTimeout(this._availabilityTimer);

        const now = Date.now();
        const nextUnavailableAt = Math.max(
            this._availabilityStartedAt + AVAILABILITY_BOOT_GRACE_MS,
            this._lastDeviceActivity + AVAILABILITY_TIMEOUT_MS
        );
        const availabilityEnabled = this.homey.settings.get('availability_enabled') !== false;
        const delay = availabilityEnabled
            ? Math.max(0, nextUnavailableAt - now)
            : AVAILABILITY_DISABLED_CHECK_MS;

        this._availabilityTimer = this.homey.setTimeout(() => {
            this._availabilityTimer = null;
            if (this.homey.settings.get('availability_enabled') === false) {
                this.scheduleAvailabilityCheck();
                return;
            }

            const idleMs = Date.now() - this._lastDeviceActivity;
            const unavailableAt = Math.max(
                this._availabilityStartedAt + AVAILABILITY_BOOT_GRACE_MS,
                this._lastDeviceActivity + AVAILABILITY_TIMEOUT_MS
            );
            if (Date.now() < unavailableAt) {
                this.scheduleAvailabilityCheck();
                return;
            }
            if (this.getAvailable()) {
                this.markUnavailable(`No Zigbee activity for ${Math.round(idleMs / 60000)} minutes`);
            }
        }, delay);
    }

    recordSendFailure(error) {
        if (!/could not reach device|timeout/i.test(error?.message || '')) return;
        if (this.homey.settings.get('availability_enabled') === false) return;
        if (Date.now() - this._availabilityStartedAt < AVAILABILITY_BOOT_GRACE_MS) return;

        const now = Date.now();
        if (now - (this._lastSendFailureAt || 0) < AVAILABILITY_FAILURE_BURST_MS) return;
        this._lastSendFailureAt = now;
        this._sendFailures = (this._sendFailures || 0) + 1;
        if (this._sendFailures >= AVAILABILITY_FAILURE_THRESHOLD && this.getAvailable()) {
            this._sendFailures = 0;
            this.markUnavailable('No response to commands');
        }
    }

    markUnavailable(reason) {
        this.setUnavailable(reason)
            .then(() => {
                if (!this.getAvailable()) this._activePoll?.onUnavailable();
            })
            .catch(this.error);
    }

    setTotalEnergy(wattHours) {
        if (!Number.isFinite(wattHours)) return;
        const kilowattHours = wattHours / 1000;
        if (this.hasCapability('meter_power')) {
            this.setCapabilityValue('meter_power', kilowattHours).catch(this.error);
        }
    }

    setExportedTotalEnergy(wattHours) {
        if (!Number.isFinite(wattHours) || !this.hasCapability('meter_power.exported')) return;
        this.setCapabilityValue('meter_power.exported', wattHours / 1000).catch(this.error);
    }

    async updateExportedEnergySupport(hasExportedEnergy) {
        const value = hasExportedEnergy ? 'yes' : 'no';
        if (this.getSetting('has_exported_energy') !== value) {
            await this.setSettings({ has_exported_energy: value });
        }

        const settings = {
            ...this.getSettings(),
            has_exported_energy: value,
        };
        await this.applyEnergyCapabilitySettings(settings);
    }

    handleFaultCode(value) {
        if (typeof value !== 'number') return;
        const tlv = value >>> 0;
        const type = (tlv >>> 24) & 0xff;
        const length = (tlv >>> 16) & 0xff;
        if ((type !== 0x06 && type !== 0x07) || length !== 2) return;

        const overloaded = ((tlv & 0xffff) & 0x04) !== 0;
        const wasOverloaded = this.getCapabilityValue('alarm_generic') === true;
        this.setCapabilityValue('alarm_generic', overloaded).catch(this.error);
        if (overloaded && !wasOverloaded) {
            setImmediate(() => {
                const { current = 0, voltage = 0, power = 0 } = this._readings;
                const settings = this.getSettings();
                const causes = [
                    ((settings.current_protect_enabled && current > settings.max_current_protect)
                        || (settings.min_current_enabled && current < settings.min_current_protect)) && 'current',
                    ((settings.voltage_protect_enabled && voltage > settings.max_voltage_protect)
                        || (settings.min_voltage_enabled && voltage < settings.min_voltage_protect)) && 'voltage',
                    settings.power_protect_enabled && power > settings.max_power_protect && 'power',
                ].filter(Boolean);

                this.homey.flow.getDeviceTriggerCard('BASIC-ZB1GSP:protection_tripped')
                    .trigger(this, { current, voltage, power }, { causes }).catch(this.error);
            });
        }
    }

    isValidReading(value) {
        return Number.isFinite(value) && value !== 0xffffffff;
    }

    toSignedValue(value) {
        return value > 0x7fffffff ? value - 0x100000000 : value;
    }

    _teardown() {
        this._activePoll?.stop();
        if (this._powerPollInterval) this.homey.clearInterval(this._powerPollInterval);
        this._powerPollInterval = null;
        if (this._settingsRetryTimer) this.homey.clearTimeout(this._settingsRetryTimer);
        this._settingsRetryTimer = null;
        for (const timer of this._pollSoonTimers || []) this.homey.clearTimeout(timer);
        this._pollSoonTimers = [];
        if (this._availabilityTimer) this.homey.clearTimeout(this._availabilityTimer);
        this._availabilityTimer = null;

        const endpoint = this.zclNode?.endpoints?.[1];
        if (endpoint?.bindings?.[CLUSTER.TIME.NAME] === this._timeServerBinding) {
            endpoint.unbind(CLUSTER.TIME.NAME);
        }
        this._timeServerBinding = null;

        if (this.node?.handleFrame === this._availabilityFrameHandler) {
            this.node.handleFrame = this._originalHandleFrame;
        }
        this._availabilityFrameHandler = null;
        this._originalHandleFrame = null;
        if (this.zclNode?.sendFrame === this._availabilitySendFrame) {
            this.zclNode.sendFrame = this._originalSendFrame;
        }
        this._availabilitySendFrame = null;
        this._originalSendFrame = null;
    }

    onUninit() {
        this._teardown();
    }

    onDeleted() {
        this._teardown();
        super.onDeleted();
    }
}

module.exports = SonoffBasicZB1GSP;
module.exports.buildMinimumLimitsBlock = buildMinimumLimitsBlock;
module.exports.parseMinimumLimitsBlock = parseMinimumLimitsBlock;