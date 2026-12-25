// Lists nearby WiFi networks in the serial monitor. Works on ESP8266 and ESP32.
#ifdef ESP8266
#include <ESP8266WiFi.h>
#else
#include <WiFi.h>
#endif

void setup() {
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
}

void loop() {
  int found = WiFi.scanNetworks();
  Serial.printf("%d networks\n", found);
  for (int i = 0; i < found; i++) {
    Serial.printf("%4d dBm  %s\n", (int)WiFi.RSSI(i), WiFi.SSID(i).c_str());
  }
  Serial.println();
  delay(5000);
}
