/* eslint-disable no-magic-numbers */
const express = require('express');
const userRoutes = require('./api/Routes/userRoutes');
const productsRoutes = require('./api/Routes/productsRoutes');
const collectorRoutes = require('./api/Routes/collectorsRoutes');
const cors = require('cors');
const saidasRoutes = require("./api/Routes/saidasRoutes");
const estoqueRoutes = require("./api/Routes/estoqueRoutes");
const uploadRoutes = require("./api/Routes/uploadRoutes");
const importarRoutes = require("./api/Routes/importarRoutes");

const app = express();

app.use(cors({
  origin: "*",
  methods: ["GET", "POST", "PUT", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));
app.options('*', cors());
app.use(express.json());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(userRoutes);
app.use(productsRoutes)
app.use(collectorRoutes)
app.use(saidasRoutes)
app.use(estoqueRoutes)
app.use(uploadRoutes)
app.use(importarRoutes)
app.use(express.static('public'));

app.get('/coffee', (_req, res) => res.status(418).end());

module.exports = app;