SONOFF Zigbee for Homey

Version 2.6.2

This app connects supported SONOFF Zigbee devices to Homey. It provides Zigbee control, device settings, and Homey Flow support for the drivers included in this version.

Supported drivers

Sonoff Basic DIN Rail Switch ZB1GSP
- DIN rail switch with power monitoring
- On/off control
- Power, voltage, and current measurements
- Imported, exported, daily, monthly, and yesterday energy values
- Overload and voltage/current protection settings
- Power-on behavior, inching, network indicator, and relay options

MINI-ZB2GS Smart Switch
- Two-channel Zigbee smart switch
- Independent on/off control for channels 1 and 2
- Strict channel 2 routing isolation for multiple paired MINI-ZB2GS devices
- Switch mode, Detach switch, power-on behavior, delay, and inching settings
- Network indicator, Turbo mode, and Sonoff-specific controls

MINI-ZB2GS-L Smart Switch
- Two-channel Zigbee smart switch
- Independent on/off control for channels 1 and 2
- Strict channel 2 routing isolation for multiple paired MINI-ZB2GS devices
- Switch mode, Detach switch, power-on behavior, delay, and inching settings
- Sonoff-specific switch configuration

ZBMINI-R2 Smart Switch
- Zigbee on/off relay switch
- Physical button and app control
- Detach switch and virtual switch modes
- Switch mode, power-on behavior (Off, On, Toggle, Previous), and delayed power-on settings
- Inching settings for automatic on or off switching
- Physical button click Flow trigger

SONOFF MINI-ZBRBS Roller Shutter
- Zigbee roller-shutter position control
- Open, close, and stop operation
- Optional Open/Stop/Close state controls
- Open, Stop, and Close Then-flow cards
- Position-based And-flow conditions
- Automatic and manual motor calibration
- Calibration status monitoring
- Motor direction reversal
- Optional position inversion
- External trigger and single-switch settings stored locally

MINI-ZBRBS settings

State control
- Disabled by default
- When enabled, Open/Stop/Close controls are shown in addition to percentage control
- Some external integrations, including Alexa, may not recognize the device while this is enabled

Invert position
- Changes how motor positions are reported and requested

Motor calibration
- Start automatic calibration
- Start manual calibration
- Mark the fully opened position
- Mark the fully closed position
- Clear calibration
- The action resets to (no action) after use

Motor calibration status
- Shows whether the motor limits are calibrated
- Preserved across app updates when the device status cannot be read temporarily

Motor direction mode
- Normal: use the standard motor direction
- Reverse: reverse Open and Close motor commands

Position control requires completed motor calibration. Perform calibration only when the cover and motor can move freely and without obstruction.

MINI-ZBRBS Flow cards

Then
- Open MINI-ZBRBS
- Stop MINI-ZBRBS
- Close MINI-ZBRBS

These cards work independently of the State control setting.

And
- The position is a selected percentage
- The position is greater than a selected percentage
- The position is less than a selected percentage
- The position is between two selected percentages

The position conditions use inclusive percentage values from 0% to 100%.

Pairing

Use the pairing instructions shown in the Homey app for each device. Keep the Zigbee coordinator powered and within range during pairing.

For the MINI-ZBRBS, hold the button on the back for approximately five seconds, or rapidly press one of the two switch inputs five times.


The app is maintained as an independent Homey integration for supported SONOFF Zigbee devices.