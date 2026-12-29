export default class Shape {
  constructor(size) { this.size = size }
  area() { return this.size * 3 }
}
export class Square extends Shape {
  area() { return this.size ** 2 }
  toString() { return `square of ${this.size}` }
}
