const source = document.getElementById("oysterun-component-data");
const data = JSON.parse(source.textContent);
const canvas = document.getElementById("comparison-chart");
const context = canvas.getContext("2d");
context.clearRect(0, 0, canvas.width, canvas.height);
context.font = "18px system-ui";
context.textBaseline = "middle";
data.labels.forEach((label, index) => {
  const y = 35 + index * 90;
  const width = Math.round((data.values[index] / data.maximum) * 460);
  context.fillStyle = "#0f172a";
  context.fillText(label, 12, y + 22);
  context.fillStyle = "#14b8a6";
  context.fillRect(180, y, width, 44);
  context.fillStyle = "#0f172a";
  context.fillText(String(data.values[index]), 190 + width, y + 22);
});
