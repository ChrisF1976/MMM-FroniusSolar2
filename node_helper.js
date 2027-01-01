const NodeHelper = require("node_helper");

module.exports = NodeHelper.create({
    config: null, // Initially, no config is set
    fetchInterval: null,

    start: function () {},

    stop: function () {
        clearInterval(this.fetchInterval);
    },

    socketNotificationReceived: function (notification, payload) {
        if (notification === "SET_CONFIG") {
            this.config = payload;
            this.startFetchingData();
        }
    },

    startFetchingData: function () {
        // Sent again on every page load, so stop the previous timer first
        clearInterval(this.fetchInterval);

        if (!this.config.InverterIP) {
            console.error("[MMM-FroniusSolar2] InverterIP is not defined.");
            return;
        }

        this.getFroniusData();
        this.fetchInterval = setInterval(() => {
            this.getFroniusData();
        }, this.config.updateInterval || 60000);
    },

    getFroniusData: async function () {
        const url = `http://${this.config.InverterIP}/solar_api/v1/GetPowerFlowRealtimeData.fcgi`;

        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
            if (!response.ok) {
                throw new Error(`HTTP error ${response.status}`);
            }
            this.sendSocketNotification("FRONIUS_DATA", this.parsePowerFlow(await response.json()));
        } catch (error) {
            // No update is sent: the display keeps the last values
            console.error("[MMM-FroniusSolar2] Error fetching Fronius data:", error.message || error);
        }
    },

    parsePowerFlow: function (data) {
        const site = data?.Body?.Data?.Site;
        if (!site) {
            const reason = data?.Head?.Status?.Reason;
            throw new Error(reason || "No power flow data in response");
        }
        const inverters = Object.values(data.Body.Data.Inverters || {});

        // Inverters without a battery may report SOC as null or 0 and must not affect the average
        const socValues = inverters
            .filter(inverter => Number.isFinite(inverter?.SOC))
            .filter(inverter => inverter.SOC !== 0 ||
                (inverter.Battery_Mode && inverter.Battery_Mode !== "disabled"))
            .map(inverter => inverter.SOC);
        const soc = socValues.length > 0
            ? Math.round(socValues.reduce((sum, value) => sum + value, 0) / socValues.length * 10) / 10
            : 0;

        // House consumption: grid plus AC output of the inverters, so that
        // conversion losses are not counted as consumption
        const acValues = inverters.map(inverter => inverter?.P).filter(Number.isFinite);
        let housePower;
        if (acValues.length > 0) {
            housePower = (site.P_Grid || 0) + acValues.reduce((sum, p) => sum + p, 0);
        } else if (Number.isFinite(site.P_Load)) {
            housePower = -site.P_Load;
        } else {
            housePower = (site.P_Grid || 0) + (site.P_Akku || 0) + (site.P_PV || 0);
        }

        return {
            P_Akku: site.P_Akku || 0,
            P_Grid: site.P_Grid || 0,
            P_Load: site.P_Load || 0,
            P_PV: site.P_PV || 0,
            P_House: housePower,
            SOC: soc,
        };
    },
});
