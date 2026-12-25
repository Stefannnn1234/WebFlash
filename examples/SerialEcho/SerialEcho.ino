// Type something in the serial monitor and the board sends it back.
void setup() {
  Serial.begin(115200);
  Serial.println("Type something and press Send");
}

void loop() {
  if (Serial.available()) {
    String text = Serial.readStringUntil('\n');
    Serial.println("You said: " + text);
  }
}
