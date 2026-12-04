# PPG laugh app

A browser app for the MAXM86161EVSYS# (BLE name `OB12SH`). It connects several devices over Web Bluetooth, writes all sensor settings, records data to the PC or to the device flash, guides a field experiment, and converts flash logs to CSV.

ブラウザで動く，MAXM86161EVSYS#用の計測アプリです．

## Use

- Android: open https://keiya5801.github.io/ppg-laugh-app/ in Chrome. Data is saved inside the browser and can be exported as a zip from the 「実験」 tab.
- PC: open the same URL in Chrome or Edge, or run it locally with `python3 serve.py`.
- Without hardware: https://keiya5801.github.io/ppg-laugh-app/?mock=1 uses a simulated device.
- Self test: https://keiya5801.github.io/ppg-laugh-app/?mock=1&selftest=1

Web Bluetooth does not work in Safari or Firefox, or on iPhone browsers.

## Privacy

The app has no server. Measured data stays in the browser or in the folder you choose, and is never sent anywhere.

## Disclaimer

This is an unofficial research tool. It is not affiliated with or endorsed by Analog Devices / Maxim Integrated.
