"use strict";

const Homey = require("homey");

/*if (process.env.DEBUGPRO === "1") {
   const inspector = require('inspector');
   inspector.close();
   inspector.open(9331, '0.0.0.0', true);
}*/

if (process.env.DEBUG === "1X") {
  const inspector = require('inspector');
  if (!inspector.url()) {
    inspector.open(9330, '0.0.0.0', true);
  }
  inspector.waitForDebugger();
}

class SonoffZigbeeApp extends Homey.App {
  onInit() {
    this.log("Sonoff Zigbee - StyraHem, initiating...");

    // Register global Action Card to update switch UI without hardware interaction
    this.homey.flow.getActionCard('set_ui_onoff')
      .registerRunListener(async (args, state) => {
        let newValue;
        if (args.status === 'toggle') {
            newValue = !args.device.getCapabilityValue('onoff');
        } else {
            newValue = args.status === 'on';
        }
        await args.device.setCapabilityValue('onoff', newValue);
        return true;
      });

    for (const [cardId, state] of [
      ['MINI-ZBRBS:open', 'up'],
      ['MINI-ZBRBS:stop', 'stop'],
      ['MINI-ZBRBS:close', 'down'],
    ]) {
      this.homey.flow.getActionCard(cardId).registerRunListener(async args => {
        await args.device.executeStateControl(state);
        return true;
      });
    }

    const getPositionPercent = args => {
      const position = args.device.getCapabilityValue('windowcoverings_set');
      return Number.isFinite(position) ? Math.round(position * 100) : null;
    };

    this.homey.flow.getConditionCard('MINI-ZBRBS:position_is')
      .registerRunListener(async args => {
        const position = getPositionPercent(args);
        return position !== null && position === Math.round(Number(args.Value));
      });

    this.homey.flow.getConditionCard('MINI-ZBRBS:position_greater')
      .registerRunListener(async args => {
        const position = getPositionPercent(args);
        return position !== null && position > Number(args.Value);
      });

    this.homey.flow.getConditionCard('MINI-ZBRBS:position_less')
      .registerRunListener(async args => {
        const position = getPositionPercent(args);
        return position !== null && position < Number(args.Value);
      });

    this.homey.flow.getConditionCard('MINI-ZBRBS:position_between')
      .registerRunListener(async args => {
        const position = getPositionPercent(args);
        const min = Number(args.MinValue);
        const max = Number(args.MaxValue);
        return position !== null && min <= max && position >= min && position <= max;
      });
  }
}

module.exports = SonoffZigbeeApp;
