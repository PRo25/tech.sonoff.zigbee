'use strict';

class ActivePoll {

    constructor(device, {
        intervalMs = 20 * 60 * 1000,
        offlineIntervalMs = 60 * 1000,
        offlineMaxMs = 15 * 60 * 1000,
    } = {}) {
        this.device = device;
        this.intervalMs = intervalMs;
        this.offlineIntervalMs = offlineIntervalMs;
        this.offlineMaxMs = offlineMaxMs;
        this._started = false;
        this._generation = 0;
        this._timer = null;
        this._offlineDelay = null;
    }

    start() {
        if (this._started) return;
        this._started = true;
        const span = this.device.getAvailable() ? this.intervalMs : this.offlineIntervalMs;
        this._schedule(Math.floor(Math.random() * span), ++this._generation);
    }

    onUnavailable() {
        if (!this._started) return;
        if (this._timer) this.device.homey.clearTimeout(this._timer);
        this._timer = null;
        this._offlineDelay = null;
        this._schedule(this._nextDelay(), ++this._generation);
    }

    stop() {
        this._started = false;
        this._generation += 1;
        if (this._timer) this.device.homey.clearTimeout(this._timer);
        this._timer = null;
    }

    async _poll() {
        const { device } = this;
        if (!device.zclNode) return;

        if (device.getAvailable()) {
            const lastSeen = device._lastDeviceActivity;
            if (lastSeen && Date.now() - lastSeen < this.intervalMs / 2) return;
        }

        try {
            const basicCluster = ActivePoll.basicCluster(device.zclNode);
            if (!basicCluster) throw new Error('No endpoint has a Basic cluster');
            await basicCluster.readAttributes(['zclVersion']);
            device.recordDeviceActivity?.();
        } catch (error) {
            device.log('[Active poll] failed:', error.message);
        }
    }

    static basicCluster(zclNode) {
        const endpoints = zclNode?.endpoints ?? {};
        if (endpoints[1]?.clusters?.basic) return endpoints[1].clusters.basic;
        for (const endpoint of Object.values(endpoints)) {
            if (endpoint?.clusters?.basic) return endpoint.clusters.basic;
        }
        return null;
    }

    _nextDelay() {
        if (this.device.getAvailable()) {
            this._offlineDelay = null;
            return this.intervalMs;
        }

        this._offlineDelay = this._offlineDelay === null
            ? this.offlineIntervalMs
            : Math.min(this._offlineDelay * 2, this.offlineMaxMs);
        return this._offlineDelay;
    }

    _schedule(delay, generation) {
        this._timer = this.device.homey.setTimeout(async () => {
            this._timer = null;
            await this._poll();
            if (this._started && generation === this._generation) {
                this._schedule(this._nextDelay(), generation);
            }
        }, delay);
    }
}

module.exports = ActivePoll;