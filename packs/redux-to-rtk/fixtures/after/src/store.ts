import { configureStore, createSlice } from "@reduxjs/toolkit";

export const counterSlice = createSlice({
  name: "counter",
  initialState: { count: 0 },
  reducers: {
    increment: (state, action) => ({ ...state, count: state.count + 1 }),
  },
});
export default counterSlice.reducer;

export const store = configureStore({ reducer: counterReducer });
