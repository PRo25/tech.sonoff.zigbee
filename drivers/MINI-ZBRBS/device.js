'use strict';

const { Cluster, CLUSTER, ZCLDataTypes } = require('zigbee-clusters');
const { DataType } = require('@athombv/data-types');
const { ZigBeeDevice } = require('homey-zigbeedriver');
const SonoffCluster = require('../../lib/SonoffCluster');

if (!Cluster.getCluster(SonoffCluster.ID)) {
    Cluster.addCluster(SonoffCluster);
}

const WindowCoveringCluster = Cluster.getCluster(CLUSTER.WINDOW_COVERING.ID);
const bitmap8Number = new DataType(
    0x18,
    'bitmap8Number',
    1,
    (buffer, value, index) => buffer.writeUInt8(Number(value) & 0xff, index),
    (buffer, index) => buffer.readUInt8(index)
);

class SonoffWindowCoveringCluster extends WindowCoveringCluster {
    static get ATTRIBUTES() {
        return {
            ...super.ATTRIBUTES,
            installedOpenLimitLift: { id: 0x0010, type: ZCLDataTypes.uint16 },
            installedClosedLimitLift: { id: 0x0011, type: ZCLDataTypes.uint16 },
            installedOpenLimitTilt: { id: 0x0012, type: ZCLDataTypes.uint16 },
            installedClosedLimitTilt: { id: 0x0013, type: ZCLDataTypes.uint16 },
            mode: { id: 0x0017, type: bitmap8Number },
        };
    }
}

Cluster.addCluster(SonoffWindowCoveringCluster);

function fromDeviceLift(liftPct, invertPosition = false) {
    if (!Number.isFinite(liftPct)) return null;
    const rawPosition = Math.min(100, Math.max(0, liftPct)) / 100;
    const homeyPosition = 1 - rawPosition;
    return invertPosition ? 1 - homeyPosition : homeyPosition;
}

function toDeviceLift(homeyPosition, invertPosition = false) {
    if (!Number.isFinite(homeyPosition)) throw new TypeError('Position must be a finite number');
    const clampedPosition = Math.min(1, Math.max(0, homeyPosition));
    const adjustedPosition = invertPosition ? 1 - clampedPosition : clampedPosition;
    return Math.round((1 - adjustedPosition) * 100);
}

const WINDOW_COVERING_STATE_COMMANDS = {
    up: 'upOpen',
    idle: 'stop',
    stop: 'stop',
    down: 'downClose',
};

class SonoffMINIZBRBS extends ZigBeeDevice {

    async onNodeInit({ zclNode }) {
        await super.onNodeInit({ zclNode });
        const endpoint = zclNode.endpoints[1];
        const cluster = endpoint.clusters[CLUSTER.WINDOW_COVERING.NAME];

        if (!cluster) {
            throw new Error('MINI-ZBRBS endpoint 1 is missing the Window Covering cluster');
        }

        this._rawLiftPosition = null;
        this._liftLimits = { open: null, closed: null };
        this._motorCalibrationStatusKnown = false;
        this.registerCapability('windowcoverings_set', CLUSTER.WINDOW_COVERING, {
            endpoint: 1,
            get: 'currentPositionLiftPercentage',
            set: 'goToLiftPercentage',
            report: 'currentPositionLiftPercentage',
            setParser: value => ({
                percentageLiftValue: toDeviceLift(value, this.getSetting('invert_position') === true),
            }),
            reportParser: value => {
                this._rawLiftPosition = value;
                this.log(`[WindowCovering] currentPositionLiftPercentage raw=${value}`);
                return fromDeviceLift(value, this.getSetting('invert_position') === true);
            },
        });

        if (!this._stateControlListenerRegistered) {
            this.registerCapabilityListener('windowcoverings_state', async state => {
                await this.executeStateControl(state);
            });
            this._stateControlListenerRegistered = true;
        }

        await this.syncStateControl(cluster);

        for (const attribute of [
            'currentPositionLiftPercentage',
            'configStatus',
            'installedOpenLimitLift',
            'installedClosedLimitLift',
            'mode',
        ]) {
            cluster.on(`attr.${attribute}`, value => {
                this.log(`[WindowCovering] attr.${attribute}:`, value);
                if (attribute === 'currentPositionLiftPercentage') {
                    this._rawLiftPosition = value;
                } else if (attribute === 'installedOpenLimitLift') {
                    this._liftLimits.open = value;
                    this.updateCalibrationStatus();
                } else if (attribute === 'installedClosedLimitLift') {
                    this._liftLimits.closed = value;
                    this.updateCalibrationStatus();
                } else if (attribute === 'mode') {
                    this.syncWindowCoveringMode(value);
                }
            });
        }

        const sonoffCluster = endpoint.clusters[SonoffCluster.NAME];
        if (sonoffCluster?.constructor?.attributes?.motorTravelCalibrationStatus) {
            sonoffCluster.on('attr.motorTravelCalibrationStatus', value => {
                this.log(`[SonoffCluster] motorTravelCalibrationStatus:`, value);
                if (Number.isFinite(value)) {
                    this._motorCalibrationStatusKnown = true;
                    this.setCalibrationStatus(value === 1 ? 'Calibrated' : 'Uncalibrated');
                }
            });
            try {
                const attributes = await sonoffCluster.readAttributes(['motorTravelCalibrationStatus']);
                if (Number.isFinite(attributes.motorTravelCalibrationStatus)) {
                    this._motorCalibrationStatusKnown = true;
                    this.setCalibrationStatus(attributes.motorTravelCalibrationStatus === 1 ? 'Calibrated' : 'Uncalibrated');
                }
            } catch (error) {
                this.log('[SonoffCluster] Calibration status read failed:', error.message);
            }
        }

        await this.readInitialWindowAttributes(cluster);
        try {
            await this.configureAttributeReporting([{
                endpointId: 1,
                cluster: CLUSTER.WINDOW_COVERING,
                attributeName: 'currentPositionLiftPercentage',
                minInterval: 1,
                maxInterval: 300,
                minChange: 1,
            }]);
        } catch (error) {
            this.error('[WindowCovering] Could not configure position reporting:', error.message);
        }

        this.log(`MINI-ZBRBS initialized (firmware ${this.getData().swBuildId || 'unknown'})`);
    }

    async readInitialWindowAttributes(cluster) {
        try {
            const attributes = await cluster.readAttributes([
                'currentPositionLiftPercentage',
                'installedOpenLimitLift',
                'installedClosedLimitLift',
                'mode',
            ]);
            this.log('[WindowCovering] initial attributes:', attributes);
            if (Number.isFinite(attributes.currentPositionLiftPercentage)) {
                this._rawLiftPosition = attributes.currentPositionLiftPercentage;
                await this.setCapabilityValue(
                    'windowcoverings_set',
                    fromDeviceLift(attributes.currentPositionLiftPercentage, this.getSetting('invert_position') === true)
                );
            }
            if (Number.isFinite(attributes.mode)) this.syncWindowCoveringMode(attributes.mode);
            this.updateCalibrationStatus(attributes);
        } catch (error) {
            this.error('[WindowCovering] Initial attribute read failed:', error.message);
        }
    }

    updateCalibrationStatus(attributes = {}) {
        if (Number.isFinite(attributes.installedOpenLimitLift)) {
            this._liftLimits.open = attributes.installedOpenLimitLift;
        }
        if (Number.isFinite(attributes.installedClosedLimitLift)) {
            this._liftLimits.closed = attributes.installedClosedLimitLift;
        }
        if (this._motorCalibrationStatusKnown) return;

        const { open: openLimit, closed: closedLimit } = this._liftLimits;
        if (!Number.isFinite(openLimit) || !Number.isFinite(closedLimit)) {
            return;
        }
        if (openLimit === 0 || closedLimit === 0) {
            this.setCalibrationStatus('Uncalibrated (motor limit is 0)');
        } else {
            this.setCalibrationStatus('Calibrated');
        }
    }

    setCalibrationStatus(value) {
        if (value === 'Unknown') {
            const persistedStatus = this.getSetting('calibration_status');
            if (persistedStatus && persistedStatus !== 'Unknown') return;
        }

        const settings = { calibration_status: value };
        if (value === 'Calibrated') {
            settings.calibration_action = 'none';
        }
        this.setSettings(settings).catch(this.error);
    }

    async executeStateControl(state) {
        const command = WINDOW_COVERING_STATE_COMMANDS[state];
        if (!command) throw new Error(`Unsupported window covering state: ${state}`);
        const cluster = this.zclNode?.endpoints?.[1]?.clusters?.[CLUSTER.WINDOW_COVERING.NAME];
        if (!cluster) throw new Error('MINI-ZBRBS endpoint 1 is missing the Window Covering cluster');
        this.log(`[WindowCovering] command ${command}`);
        await cluster[command]();
        if (this.hasCapability('windowcoverings_state')) {
            await this.setCapabilityValue('windowcoverings_state', state === 'stop' ? 'idle' : state);
        }
    }

    async syncStateControl(cluster, enabledOverride) {
        const enabled = enabledOverride === undefined
            ? this.getSetting('state_control') === true
            : enabledOverride === true;
        if (enabled) {
            if (!this.hasCapability('windowcoverings_state')) {
                await this.addCapability('windowcoverings_state');
            }
        } else if (this.hasCapability('windowcoverings_state')) {
            await this.removeCapability('windowcoverings_state');
        }
    }

    syncWindowCoveringMode(value) {
        this.setSettings({ window_covering_mode: (value & 0x01) ? 'reverse_motor_direction' : 'normal' })
            .catch(this.error);
    }

    async onSettings({ newSettings, changedKeys }) {
        if (changedKeys.includes('state_control')) {
            const cluster = this.zclNode?.endpoints?.[1]?.clusters?.[CLUSTER.WINDOW_COVERING.NAME];
            if (cluster) await this.syncStateControl(cluster, newSettings.state_control);
        }

        if (changedKeys.includes('calibration_action') && newSettings.calibration_action !== 'none') {
            await this.setSettings({ calibration_action: 'none' }).catch(this.error);

            const sonoffCluster = this.zclNode?.endpoints?.[1]?.clusters?.[SonoffCluster.NAME];
            const actions = {
                start_automatic: 2,
                start_manual: 3,
                clear: 4,
                manual_2_fully_opened: 7,
                manual_3_fully_closed: 8,
            };
            try {
                if (!sonoffCluster?.constructor?.attributes?.motorTravelCalibrationAction) {
                    throw new Error('Motor travel calibration action attribute is not defined');
                }
                await sonoffCluster.writeAttributes({
                    motorTravelCalibrationAction: actions[newSettings.calibration_action],
                });
            } catch (error) {
                this.error('[MINI-ZBRBS] Calibration action write failed:', error.message);
            }
            await this.setSettings({ calibration_action: 'none' }).catch(this.error);
        }

        if (changedKeys.includes('invert_position') && Number.isFinite(this._rawLiftPosition)) {
            await this.setCapabilityValue(
                'windowcoverings_set',
                fromDeviceLift(this._rawLiftPosition, newSettings.invert_position === true)
            ).catch(this.error);
        }

        if (changedKeys.includes('window_covering_mode')) {
            const cluster = this.zclNode?.endpoints?.[1]?.clusters?.[CLUSTER.WINDOW_COVERING.NAME];
            try {
                if (!cluster?.constructor?.attributes?.mode) {
                    throw new Error('Window Covering mode attribute is not defined in the cluster schema');
                }
                const { mode = 0 } = await cluster.readAttributes(['mode']);
                const reverseLift = ['reverse_lift', 'reverse_motor_direction'].includes(newSettings.window_covering_mode);
                const updatedMode = reverseLift ? (mode | 0x01) : (mode & ~0x01);
                await cluster.writeAttributes({ mode: updatedMode });
            } catch (error) {
                this.log('[WindowCovering] Experimental mode was not written:', error.message);
            }
        }

        for (const key of ['external_trigger_mode', 'single_switch_mode']) {
            if (changedKeys.includes(key)) {
                this.log(`[MINI-ZBRBS] ${key} is stored locally only; no verified writable cluster attribute is registered.`);
            }
        }
    }
}

module.exports = SonoffMINIZBRBS;
module.exports.fromDeviceLift = fromDeviceLift;
module.exports.toDeviceLift = toDeviceLift;