const { Cluster, ZCLDataTypes } = require("zigbee-clusters");
const { DataType } = require('@athombv/data-types');

// BITMAP8 type (ZCL type ID 0x18) that serializes/deserializes as a plain number.
// ZCLDataTypes.map8() returns a Bitmap object whose setBits() is not implemented,
// so it cannot be used for writeAttributes. This type uses raw uint8 read/write
// while advertising the BITMAP8 wire type that the Sonoff device requires.
const bitmap8 = new DataType(
    0x18,          // ZCL type ID for BITMAP8
    'bitmap8',
    1,             // 1 byte
    (buf, v, i) => buf.writeUInt8(typeof v === 'number' ? v & 0xFF : 0, i),
    (buf, i) => buf.readUInt8(i)
);

// BITMAP32 type (ZCL type ID 0x1B) that serializes/deserializes as a plain number.
const bitmap32 = new DataType(
    0x1b,          // ZCL type ID for BITMAP32
    'bitmap32',
    4,             // 4 bytes
    (buf, v, i) => buf.writeUInt32LE(typeof v === 'number' ? v : 0, i),
    (buf, i) => buf.readUInt32LE(i)
);

const rawString = new DataType(
    0x42,
    'rawString',
    -0,
    (buf, value, index) => {
        const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
        buf.writeUInt8(bytes.length, index);
        bytes.copy(buf, index + 1);
        return bytes.length + 1;
    },
    (buf, index, returnLength) => {
        let result = Buffer.alloc(0);
        let length = 0;
        if (buf.length > index) {
            const count = buf.readUInt8(index);
            result = buf.slice(index + 1, index + 1 + count);
            length = 1 + count;
        }
        return returnLength ? { result, length } : result;
    }
);

class SonoffCluster extends Cluster {

    static get ID() {
        return 64529;
    }

    static get NAME() {
        return 'SonoffCluster';
    }

    static get ATTRIBUTES() {
        return {
            child_lock: { id: 0x0000, type: ZCLDataTypes.bool },
            fault_code: { id: 0x0010, type: ZCLDataTypes.int32, manufacturerId: 0x1286 },
            TurboMode: { id: 0x0012, type: ZCLDataTypes.int16 },
            power_on_delay_state: { id: 0x0014, type: ZCLDataTypes.bool },
            power_on_delay_time: { id: 0x0015, type: ZCLDataTypes.uint16 },
            switch_mode: { id: 0x0016, type: ZCLDataTypes.uint8 },
            detach_mode: { id: 0x0017, type: ZCLDataTypes.bool },
            deviceWorkMode: { id: 0x0018, type: ZCLDataTypes.uint8 },
            detach_relay_mode2: { id: 0x0019, type: bitmap8 },
            inching_control_bits: { id: 0x001c, type: bitmap32 },
            network_led: { id: 0x0001, type: ZCLDataTypes.bool, manufacturerId: 0x1286 },
            motorTravelCalibrationAction: { id: 0x5001, type: ZCLDataTypes.uint8 },
            motorTravelCalibrationStatus: { id: 0x5012, type: ZCLDataTypes.uint8 },
            motorRunStatus: { id: 0x5013, type: ZCLDataTypes.uint8 },
            backlight: { id: 0x0002, type: ZCLDataTypes.bool },
            tamper: { id: 0x2000, type: ZCLDataTypes.uint8 },
            illuminance: { id: 0x2001, type: ZCLDataTypes.uint8 },
            open_window: { id: 0x6000, type: ZCLDataTypes.bool },
            frost_protection_temperature: { id: 0x6002, type: ZCLDataTypes.int16 },
            idle_steps: { id: 0x6003, type: ZCLDataTypes.uint16 },
            closing_steps: { id: 0x6004, type: ZCLDataTypes.uint16 },
            valve_opening_limit_voltage: { id: 0x6005, type: ZCLDataTypes.uint16 },
            valve_closing_limit_voltage: { id: 0x6006, type: ZCLDataTypes.uint16 },
            valve_motor_running_voltage: { id: 0x6007, type: ZCLDataTypes.uint16 },
            valve_opening_degree: { id: 0x600b, type: ZCLDataTypes.uint8 },
            valve_closing_degree: { id: 0x600c, type: ZCLDataTypes.uint8 },
            acCurrentCurrentValue: { id: 0x7004, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            acCurrentVoltageValue: { id: 0x7005, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            acCurrentPowerValue: { id: 0x7006, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            outlet_control_protect: { id: 0x7007, type: ZCLDataTypes.uint8, manufacturerId: 0x1286 },
            limits_of_threshold_value: { id: 0x7003, type: rawString, manufacturerId: 0x1286 },
            energyToday: { id: 0x7009, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            energyMonth: { id: 0x700a, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            energyYesterday: { id: 0x700b, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            outputEnergyToday: { id: 0x7018, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            outputEnergyMonth: { id: 0x7019, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            totalOutputEnergyConsumption: { id: 0x701f, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            acCurrentMaxOverloadEnable: { id: 0x700c, type: ZCLDataTypes.uint8, manufacturerId: 0x1286 },
            acCurrentMaxOverload: { id: 0x700d, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            acVoltageMaxOverloadEnable: { id: 0x700e, type: ZCLDataTypes.uint8, manufacturerId: 0x1286 },
            acVoltageMaxOverload: { id: 0x700f, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            acPowerMaxOverloadEnable: { id: 0x7010, type: ZCLDataTypes.uint8, manufacturerId: 0x1286 },
            acPowerMaxOverload: { id: 0x7011, type: ZCLDataTypes.uint32, manufacturerId: 0x1286 },
            protocolDataReport: { id: 0x0022, type: ZCLDataTypes.buffer }
        };
    }

    static get COMMANDS() {
        return {
            protocolData: {
                id: 0x01,
                manufacturerId: 0x1286, // Sonoff/eWeLink manufacturer code
                args: {
                    data: ZCLDataTypes.buffer
                }
            }
        };
    }

    static get COMMANDS_RESPONSE() {
        return {
            protocolDataResponse: {
                // cmdId 0x0B: device acknowledgement to protocolData commands (e.g. inching)
                id: 0x0B,
                manufacturerId: 0x1286,
                args: {
                    status: ZCLDataTypes.uint8,
                    reserved: ZCLDataTypes.uint8,
                }
            }
        };
    }

    // Handlers for device responses — no-op, prevents unknown_command_received errors
    protocolDataResponse(/* payload */) { }

    // Catch the duplicate global defaultResponse (0x0B) sent by some Sonoff firmwares
    // that incorrectly attach the manufacturerSpecific flag without the clusterSpecific bit.
    // This prevents the library from throwing "unknown_command_received" after the transaction is already completed.
    onDefaultResponse() { }
}

module.exports = SonoffCluster;